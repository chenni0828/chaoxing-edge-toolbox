import { isSupportedContent } from '../../core/background-context';
import { readApiStatus, requireApiConfig } from '../api-settings/background';
import { ModelRequestError, requestChatCompletion, type ChatMessage } from '../api-settings/model-client';
import { API_SETTINGS_KEY } from '../api-settings/types';
import type { BankEntry } from '../answer-exchange/types';
import { waitForProvider } from '../answer-pacing/background';
import { PACING_SETTINGS_KEY } from '../answer-pacing/types';
import { readStoredLocalBank } from '../local-question-bank/background';
import { readQuestionBankStatus, requireQuestionBankConfig } from '../question-bank/background';
import { queryQuestionBank, QuestionBankError } from '../question-bank/service';
import { QUESTION_BANK_SETTINGS_KEY } from '../question-bank/types';
import type { ApplicableAnswer, PreparedQuestion, QuestionSnapshot } from '../question-answer/types';
import { readStoredSettings } from '../toolbox-settings/background';
import { isFeatureEnabled, normalizeSettings, SETTINGS_KEY } from '../toolbox-settings/types';
import { QUICK_LOOKUP_PORT, type QuickLookupMatch, type QuickLookupResult, type QuickLookupSource } from './types';

const activeTabs = new Map<number, AbortController>();
const SYSTEM_PROMPT = '你是一个严谨的课程学习查题助手。请根据用户提供的题目内容，直接先给出明确、简洁的参考答案（选择题标明正确选项及内容，判断题标明正确/错误，简答题分点作答），再附 1 至 3 句简明核心依据。如果题目缺失选项或信息不足，请如实说明不要编造。';

const normalize = (value: string): string => value.normalize('NFC').replace(/\s+/g, ' ').trim();
const isRecord = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value));

function formatBankAnswer(question: QuestionSnapshot, answer: ApplicableAnswer): string {
  const optionText = (ids: string[], options = question.options) => ids.map(id => {
    const found = options.find(item => item.id === id);
    return found ? `${found.label} · ${found.text}` : id;
  }).join('；');
  if (answer.code !== undefined) return answer.code || '（空代码）';
  if (answer.choices?.length) return optionText(answer.choices);
  if (answer.texts?.length) return answer.texts.map((text, index) => `${index + 1}. ${text}`).join('\n');
  if (answer.matches?.length) return answer.matches.map((id, index) => `${index + 1}. ${optionText([id], question.fields[index]?.options)}`).join('\n');
  if (answer.children?.length) {
    return answer.children.map((child, index) => {
      const target = question.children.find(item => item.id === child.id);
      return `子题 ${index + 1}：${optionText(child.choices, target?.options)}`;
    }).join('\n');
  }
  return '（无可用答案文本）';
}

/** Pure text lookup against local question bank (exact stem first, then substring match). */
export function searchLocalBankText(query: string, entries: BankEntry[], limit = 3): QuickLookupMatch[] {
  const needle = normalize(query);
  if (needle.length < 2) return [];
  const lowerNeedle = needle.toLowerCase();
  const scored: Array<{ match: QuickLookupMatch; score: number }> = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const stem = normalize(entry.question.stem);
    if (!stem) continue;
    const lowerStem = stem.toLowerCase();
    const exact = lowerStem === lowerNeedle;
    const partial = !exact && needle.length >= 4 && (lowerStem.includes(lowerNeedle) || lowerNeedle.includes(lowerStem));
    if (!exact && !partial) continue;
    const answer = formatBankAnswer(entry.question, entry.answer);
    const dedupeKey = `${lowerStem}\n${answer}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    const ratio = Math.min(lowerStem.length, lowerNeedle.length) / Math.max(lowerStem.length, lowerNeedle.length);
    scored.push({ match: { stem, answer, exact }, score: exact ? 2 : ratio });
  }
  scored.sort((left, right) => right.score - left.score);
  return scored.slice(0, limit).map(item => item.match);
}

function freeTextPreparedQuestion(query: string): PreparedQuestion {
  return {
    question: {
      key: 'quick-lookup',
      fingerprint: 'quick-lookup',
      number: '1',
      kind: 'unsupported',
      stem: query,
      options: [],
      fields: [],
      children: [],
      images: [],
      supported: false,
    },
    images: [],
    suggestionTitle: query,
    suggestionOptions: '',
  };
}

class QuickLookupError extends Error {}

function safeErrorMessage(error: unknown): string {
  if (error instanceof ModelRequestError && error.code === 'network') {
    return '模型服务网络请求失败，请检查网络与 API 域名权限后重试。';
  }
  if (error instanceof QuickLookupError || error instanceof QuestionBankError || error instanceof ModelRequestError) {
    return error.message.slice(0, 500);
  }
  return '查题请求失败，请检查配置与网络后重试。';
}

export async function resolveQuickLookup(
  rawQuery: string,
  source: QuickLookupSource,
  signal: AbortSignal,
  onProgress: (text: string) => void,
  onStatus: (text: string) => void,
): Promise<QuickLookupResult> {
  const query = normalize(rawQuery);
  if (query.length < 2 || query.length > 4000) {
    throw new QuickLookupError('请输入 2 至 4000 字的题目内容后再查询。');
  }
  const settings = await readStoredSettings();
  if (!settings.enabled) throw new QuickLookupError('工具箱已暂停，请先开启工具箱。');
  if (signal.aborted) throw new QuickLookupError('已取消查题。');

  // Step 1: Local Question Bank
  if (source === 'local' || source === 'auto') {
    onStatus('正在查询本地题库…');
    const entries = await readStoredLocalBank().catch(() => [] as BankEntry[]);
    if (signal.aborted) throw new QuickLookupError('已取消查题。');
    const matches = searchLocalBankText(query, entries);
    if (matches.length) {
      const answerText = matches.length === 1
        ? matches[0].answer
        : matches.map((item, idx) => `候选 ${idx + 1}：${item.answer}`).join('\n');
      onProgress(answerText);
      return {
        status: 'found',
        source: 'local-bank',
        answerText,
        matches,
        message: matches[0].exact ? '已精确命中本地题库。' : `在本地题库中找到 ${matches.length} 条相近题目，请对照原题核对。`,
      };
    }
    if (source === 'local') {
      return {
        status: 'not-found',
        source: 'none',
        answerText: '',
        message: entries.length ? '本地题库未匹配到相关题目，可切换言溪题库或 AI 查询。' : '本机尚未存入本地题库，可先导入题库或切换其他来源。',
      };
    }
  }

  // Step 2: Question Bank (Enncy)
  const bankStatus = source === 'bank' || source === 'auto' ? await readQuestionBankStatus() : undefined;
  const bankReady = Boolean(bankStatus?.configured && bankStatus.authorized);
  if (source === 'bank' && !bankReady) {
    return {
      status: 'not-found',
      source: 'none',
      answerText: '',
      missingConfig: 'bank',
      message: bankStatus?.configured ? '言溪题库域名尚未授权，请在言溪设置中重新保存并授权。' : '尚未配置言溪题库，请先前往言溪设置保存 Token。',
    };
  }
  if ((source === 'bank' || (source === 'auto' && bankReady))) {
    const config = await requireQuestionBankConfig();
    if (signal.aborted) throw new QuickLookupError('已取消查题。');
    await waitForProvider('bank', signal, onStatus);
    if (signal.aborted) throw new QuickLookupError('已取消查题。');
    onStatus('正在查询言溪题库…');
    const result = await queryQuestionBank(config, freeTextPreparedQuestion(query), signal, true);
    if (signal.aborted) throw new QuickLookupError('已取消查题。');
    if (result.status === 'answer' && result.text.trim()) {
      onProgress(result.text);
      return {
        status: 'found',
        source: result.source === 'bank-ai' ? 'bank-ai' : 'bank',
        answerText: result.text.trim(),
        tags: result.tags,
        message: result.message || '已从言溪题库获取参考答案。',
      };
    }
    if (source === 'bank') {
      return {
        status: 'not-found',
        source: 'none',
        answerText: '',
        tags: result.tags,
        message: result.message || '言溪题库未命中该题，可切换 AI 查询。',
      };
    }
  }

  // Step 3: AI Model
  const aiFeatureEnabled = isFeatureEnabled(settings, 'ai-answer');
  const aiStatus = await readApiStatus();
  const aiReady = aiFeatureEnabled && aiStatus.configured && aiStatus.authorized;
  if (!aiReady) {
    if (source === 'ai') {
      return {
        status: 'not-found',
        source: 'none',
        answerText: '',
        missingConfig: 'ai',
        message: !aiFeatureEnabled ? 'AI 作答功能已关闭，请在功能设置中开启。'
          : !aiStatus.configured ? '尚未配置 AI 接口，请前往 API 设置填写地址、Key 与模型。'
            : 'AI 域名尚未授权，请在 API 设置重新保存并授权。',
      };
    }
    return {
      status: 'not-found',
      source: 'none',
      answerText: '',
      missingConfig: bankReady ? 'ai' : 'any',
      message: bankReady
        ? '本地题库与言溪题库均未命中，且 AI 尚未就绪；配置 AI 后可自动补充解答。'
        : '未命中本地题库，且尚未配置言溪题库或 AI 接口。',
    };
  }

  const apiConfig = await requireApiConfig();
  if (signal.aborted) throw new QuickLookupError('已取消查题。');
  await waitForProvider('ai', signal, onStatus);
  if (signal.aborted) throw new QuickLookupError('已取消查题。');
  onStatus(`正在请求 AI（${apiConfig.model}）…`);
  const messages: ChatMessage[] = [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: query },
  ];
  const answerText = await requestChatCompletion(apiConfig, messages, signal, onProgress);
  return {
    status: 'found',
    source: 'ai',
    answerText,
    message: `由 ${apiConfig.model} 生成，仅供参考。`,
  };
}

export function installQuickLookupBroker(): void {
  chrome.tabs.onRemoved.addListener(tabId => { activeTabs.get(tabId)?.abort(); activeTabs.delete(tabId); });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    const settingsChange = changes[SETTINGS_KEY];
    const disabled = settingsChange && !normalizeSettings(settingsChange.newValue).enabled;
    if (disabled || changes[API_SETTINGS_KEY] || changes[QUESTION_BANK_SETTINGS_KEY] || changes[PACING_SETTINGS_KEY]) {
      for (const abort of activeTabs.values()) abort.abort();
    }
  });
  chrome.permissions.onRemoved.addListener(() => { for (const abort of activeTabs.values()) abort.abort(); });
  chrome.runtime.onConnect.addListener(port => {
    if (port.name !== QUICK_LOOKUP_PORT) return;
    const sender = port.sender;
    if (!sender || sender.frameId !== 0 || sender.tab?.id === undefined
      || !(isSupportedContent(sender, 'chaoxing') || isSupportedContent(sender, 'zjooc'))) {
      port.disconnect();
      return;
    }
    const tabId = sender.tab.id;
    const abort = new AbortController();
    let started = false;
    let connected = true;
    let heartbeatTimer: ReturnType<typeof setTimeout> | undefined;
    const clearHeartbeat = () => { if (heartbeatTimer) clearTimeout(heartbeatTimer); heartbeatTimer = undefined; };
    const send = (message: Record<string, unknown>) => {
      if (!connected || abort.signal.aborted) return;
      try { port.postMessage(message); } catch { abort.abort(); }
    };
    const heartbeat = () => {
      clearHeartbeat();
      heartbeatTimer = setTimeout(() => { abort.abort(); try { port.disconnect(); } catch { /* Closed. */ } }, 45000);
    };
    abort.signal.addEventListener('abort', () => {
      clearHeartbeat();
      if (connected) { connected = false; try { port.disconnect(); } catch { /* Closed. */ } }
    }, { once: true });
    port.onDisconnect.addListener(() => { void chrome.runtime.lastError; connected = false; clearHeartbeat(); abort.abort(); });
    port.onMessage.addListener((message: unknown) => {
      if (!isRecord(message)) return;
      if (message.type === 'cancel') { abort.abort(); clearHeartbeat(); return; }
      if (message.type === 'heartbeat') { if (started && !abort.signal.aborted) { heartbeat(); send({ type: 'heartbeat' }); } return; }
      if (started || message.type !== 'lookup') return;
      started = true;
      const query = typeof message.query === 'string' ? message.query : '';
      const source = message.source;
      if (!query.trim() || query.length > 4000 || (source !== 'auto' && source !== 'local' && source !== 'bank' && source !== 'ai')) {
        send({ type: 'error', error: '查题参数无效，请检查题目内容与来源选择。' });
        return;
      }
      void (async () => {
        try {
          if (activeTabs.has(tabId)) throw new QuickLookupError('当前标签页已有查题请求正在进行，请先停止后再试。');
          activeTabs.set(tabId, abort);
          heartbeat();
          const result = await resolveQuickLookup(
            query,
            source,
            abort.signal,
            text => send({ type: 'progress', text }),
            text => send({ type: 'status', text }),
          );
          send({ type: 'result', result });
        } catch (error) {
          send({ type: 'error', error: safeErrorMessage(error) });
        } finally {
          clearHeartbeat();
          if (activeTabs.get(tabId) === abort) activeTabs.delete(tabId);
        }
      })();
    });
  });
}
