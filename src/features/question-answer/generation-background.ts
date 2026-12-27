import { isSupportedContent } from '../../core/background-context';
import { readApiStatus, requireApiConfig } from '../api-settings/background';
import { API_SETTINGS_KEY } from '../api-settings/types';
import { ModelRequestError } from '../api-settings/model-client';
import { generateQuestionAnswer, QuestionAiAnswerError } from '../ai-answer/question-provider';
import { requireQuestionBankConfig } from '../question-bank/background';
import { queryQuestionBank, QuestionBankError } from '../question-bank/service';
import { QUESTION_BANK_SETTINGS_KEY } from '../question-bank/types';
import { readStoredSettings } from '../toolbox-settings/background';
import { normalizeSettings, SETTINGS_KEY } from '../toolbox-settings/types';
import { waitForProvider } from '../answer-pacing/background';
import { PACING_SETTINGS_KEY } from '../answer-pacing/types';
import { isStudyQuizQuestion } from '../chapter-study/protocol';
import { isPreparedQuestion } from './protocol';
import { generateQuestionReview, isQuestionReviewRequest, QuestionReviewError } from './review';
import { clearSessionCache, lookupSessionCache, saveSessionCache } from './session-cache';
import { answerSourceChanged, readAnswerPreferences, readAnswerSourcesStatus } from './source-background';
import { planAnswerSource } from './source-status';
import { ANSWER_GENERATION_PORT, ANSWER_PREFERENCES_KEY, type AnswerGenerationMode, type AnswerResult, type AnswerSourceMode, type PreparedQuestion } from './types';

export { ANSWER_GENERATION_PORT } from './types';

const activeTabs = new Map<number, { abort: AbortController; videoQuiz: boolean }>();
const object = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const only = (value: object, keys: string[]) => Object.keys(value).every(key => keys.includes(key));

class QuestionGenerationError extends Error {}

/** Native/storage errors can contain URLs or other private context; only known local messages cross the port. */
export function generationErrorMessage(error: unknown): string {
  if (error instanceof ModelRequestError && error.code === 'network') return '模型服务网络请求失败，请检查网络和 API 域名权限后手动重试。';
  if (error instanceof QuestionBankError || error instanceof ModelRequestError || error instanceof QuestionAiAnswerError
      || error instanceof QuestionReviewError || error instanceof QuestionGenerationError) {
    return error.message.slice(0, 500);
  }
  return '答题请求失败，请检查配置和网络后手动重试。';
}

/** Accept data only: no endpoint, token, request headers or arbitrary provider settings. */
export function validatePreparedQuestion(value: unknown, force = false): value is PreparedQuestion {
  if (!isPreparedQuestion(value) || !only(value, ['question', 'images', 'suggestionTitle', 'suggestionOptions', ...(force ? ['omittedImages'] : [])])) return false;
  const question = value.question;
  if ((!force && (!question.supported || question.kind === 'unsupported')) || !question.key || !question.fingerprint
      || question.textRecognition?.status === 'pending'
      || !only(question, ['key', 'fingerprint', 'number', 'kind', 'stem', 'options', 'fields', 'children', 'images', 'supported', 'reason', 'textRecognition', 'program', 'forceWritable'])) return false;
  const optionValid = (option: object) => only(option, ['id', 'label', 'text']);
  if (!question.options.every(optionValid) || !question.fields.every(field => only(field, ['id', 'options']) && (!field.options || field.options.every(optionValid)))
      || !question.children.every(child => only(child, ['id', 'stem', 'options']) && child.options.every(optionValid))) return false;
  if (question.images.length !== value.images.length + (value.omittedImages?.length ?? 0) || new Set(question.images).size !== question.images.length) return false;
  if (!question.stem.trim() && !question.images.length && !(force && question.options.length)) return false;
  if (!question.images.every(image => {
    // The shared question validator has already bounded and validated inline image bytes.
    if (image.startsWith('data:image/')) return true;
    try { const url = new URL(image); return ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password; } catch { return false; }
  })) return false;
  let textSize = value.suggestionTitle.length + value.suggestionOptions.length;
  const boundedText = (entry: unknown): boolean => {
    if (typeof entry === 'string') { textSize += entry.length; return textSize <= 256_000; }
    if (Array.isArray(entry)) return entry.every(boundedText);
    return !object(entry) || Object.values(entry).every(boundedText);
  };
  return boundedText({ ...question, images: [] });
}

async function requireAnswerEnabled(ai = false, videoQuiz = false): Promise<void> {
  const settings = await readStoredSettings();
  if (!settings.enabled || !settings.features['question-answer']) throw new QuestionGenerationError('题库与 AI 答题已关闭，请先开启功能。');
  if (ai && !settings.features['ai-answer']) throw new QuestionGenerationError('AI 作答已关闭，未请求模型；请启用后重试。');
  if (videoQuiz && !settings.features['chapter-study']) throw new QuestionGenerationError('章节学习已关闭，未请求视频题答案。');
}

export async function resolveQuestionAnswer(
  prepared: PreparedQuestion, source: AnswerSourceMode, signal: AbortSignal, onProgress: (text: string) => void,
  onStatus: (text: string) => void = onProgress, mode: AnswerGenerationMode = 'generate', bypassCache = false,
): Promise<AnswerResult> {
  await requireAnswerEnabled();
  if (signal.aborted) throw new QuestionGenerationError('已取消答题。');
  const [sources, preferences] = await Promise.all([readAnswerSourcesStatus(), readAnswerPreferences()]);
  if (signal.aborted) throw new QuestionGenerationError('已取消答题。');
  if (!sources.selection) throw new QuestionGenerationError('请先在答题面板选择答题来源；配置 API 不会自动选择 AI。');
  if (source !== sources.selection) throw new QuestionGenerationError('答题来源已更改，请确认当前选择后重新开始。');
  if (mode === 'force-ai') {
    if (source === 'bank') throw new QuestionGenerationError('仅言溪模式下请先切换到允许 AI 的答题来源。');
    return generateAiQuestion(prepared, signal, onProgress, onStatus, false, true);
  }
  const program = prepared.question.kind === 'program';
  if (program && source === 'bank') return {
    status: 'no-answer', source: 'bank', text: '', message: '程序题需要 AI 生成代码；请将答题来源切换为“仅 AI”或“言溪优先，AI 补充”。',
  };
  const incomplete = Boolean(prepared.question.textRecognition);
  const lookup = mode === 'bank-lookup';
  if (incomplete && source === 'bank' && !lookup) return {
    status: 'no-answer', source: 'bank', text: '', message: '本题含未识别文字，未查询言溪题库；请切换为 AI 或“言溪优先，AI 补充”。',
  };
  const plan = planAnswerSource(source, sources, incomplete && !lookup, program);
  if (lookup && plan.first !== 'bank') throw new QuestionGenerationError('当前来源不允许查询言溪题库，请核对设置。');
  if (!plan.first) throw new QuestionGenerationError(plan.message);

  const cacheEnabled = preferences.sessionCache && mode === 'generate' && !incomplete;
  const aiModel = cacheEnabled && source !== 'bank' ? (await readApiStatus().catch(() => undefined))?.model || undefined : undefined;
  if (cacheEnabled && !bypassCache) {
    const cached = await lookupSessionCache(prepared.question, source, aiModel).catch(() => undefined);
    if (signal.aborted) throw new QuestionGenerationError('已取消答题。');
    if (cached) {
      onStatus('命中本次会话缓存…');
      onProgress(cached.text);
      return cached;
    }
  }

  let resolved: AnswerResult | undefined;
  if (plan.first === 'bank') {
    const config = await requireQuestionBankConfig().catch(() => { throw new QuestionGenerationError('言溪题库配置不可用，请在设置页检查 Token 和域名授权。'); });
    if (signal.aborted) throw new QuestionGenerationError('已取消答题。');
    await waitForProvider('bank', signal, onStatus);
    if (signal.aborted) throw new QuestionGenerationError('已取消答题。');
    onStatus('正在查询言溪题库…');
    const result = await queryQuestionBank(config, prepared, signal, lookup);
    if (signal.aborted) throw new QuestionGenerationError('已取消答题。');
    if (lookup || source === 'bank' || result.status === 'answer') {
      resolved = result;
    } else if (!plan.fallback) {
      resolved = { ...result, message: `言溪未返回可应用答案，本题保留待处理。${plan.message}` };
    } else if (prepared.images.length && !sources.ai.supportsImages) {
      resolved = { ...result, message: '言溪未命中；本题含图片，当前模型未开启图片输入，如模型支持识图可在「API 设置 → 高级选项与数据说明」中开启「此模型支持图片输入」。' };
    } else {
      onStatus('言溪未返回可应用答案，正在准备 AI 补充…');
    }
  } else if (source === 'prefer-bank') {
    onStatus(program ? '程序题将由 AI 生成代码…' : incomplete ? '本题含未识别文字，跳过言溪题库，正在使用 AI…' : '未配置言溪题库，正在使用 AI 答题…');
  }
  if (!resolved) resolved = await generateAiQuestion(prepared, signal, onProgress, onStatus);
  if (cacheEnabled && resolved.status === 'answer' && resolved.answer) {
    const modelForSave = resolved.source === 'ai' ? aiModel ?? (await readApiStatus().catch(() => undefined))?.model : undefined;
    await saveSessionCache(prepared.question, resolved, modelForSave).catch(() => undefined);
  }
  return resolved;
}

async function generateAiQuestion(
  prepared: PreparedQuestion, signal: AbortSignal, onProgress: (text: string) => void,
  onStatus: (text: string) => void, videoQuiz = false, forceAi = false,
): Promise<AnswerResult> {
  await requireAnswerEnabled(true, videoQuiz);
  const config = await requireApiConfig().catch(() => { throw new QuestionGenerationError('AI 配置不可用，请在设置页检查接口、模型和域名授权。'); });
  if (signal.aborted) throw new QuestionGenerationError('已取消答题。');
  await waitForProvider('ai', signal, onStatus);
  if (signal.aborted) throw new QuestionGenerationError('已取消答题。');
  onStatus('正在请求 AI 答案…');
  return generateQuestionAnswer(config, prepared, signal, onProgress, forceAi);
}

export async function resolveQuestionReview(
  request: Parameters<typeof generateQuestionReview>[1],
  signal: AbortSignal,
  onProgress: (text: string) => void,
  onStatus: (text: string) => void = onProgress,
): ReturnType<typeof generateQuestionReview> {
  await requireAnswerEnabled(true);
  if (signal.aborted) throw new QuestionGenerationError('已取消整卷复检。');
  const config = await requireApiConfig().catch(() => {
    throw new QuestionGenerationError('AI 配置不可用，请在设置页检查接口、模型和域名授权。');
  });
  if (signal.aborted) throw new QuestionGenerationError('已取消整卷复检。');
  await waitForProvider('ai', signal, onStatus);
  if (signal.aborted) throw new QuestionGenerationError('已取消整卷复检。');
  onStatus('正在请求 AI 整卷复检…');
  return generateQuestionReview(config, request, signal, onProgress);
}

export function installQuestionGenerationBroker(): void {
  chrome.tabs.onRemoved.addListener(tabId => { activeTabs.get(tabId)?.abort.abort(); activeTabs.delete(tabId); });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    const settings = changes[SETTINGS_KEY];
    const before = normalizeSettings(settings?.oldValue);
    const after = normalizeSettings(settings?.newValue);
    const aiChanged = Boolean(changes[API_SETTINGS_KEY] || changes[PACING_SETTINGS_KEY])
      || before.enabled !== after.enabled
      || (['chapter-study', 'question-answer', 'ai-answer'] as const).some(id => before.features[id] !== after.features[id]);
    const sourcesChanged = Boolean(settings || changes[QUESTION_BANK_SETTINGS_KEY] || answerSourceChanged(changes[ANSWER_PREFERENCES_KEY]));
    if (changes[API_SETTINGS_KEY]) void clearSessionCache('ai').catch(() => undefined);
    if (changes[QUESTION_BANK_SETTINGS_KEY]) void clearSessionCache('bank').catch(() => undefined);
    for (const request of activeTabs.values()) {
      if (aiChanged || (!request.videoQuiz && sourcesChanged)) request.abort.abort();
    }
  });
  chrome.permissions.onRemoved.addListener(() => { for (const request of activeTabs.values()) request.abort.abort(); });
  chrome.runtime.onConnect.addListener(port => {
    if (port.name !== ANSWER_GENERATION_PORT) return;
    const sender = port.sender;
    if (!sender || sender.frameId !== 0 || sender.tab?.id === undefined
      || !(isSupportedContent(sender, 'chaoxing') || isSupportedContent(sender, 'zjooc'))) {
      port.disconnect(); return;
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
      // The content client sends a heartbeat every 15 seconds; a vanished page cannot leave a chargeable request running.
      heartbeatTimer = setTimeout(() => { abort.abort(); try { port.disconnect(); } catch { /* Already closed. */ } }, 45000);
    };
    abort.signal.addEventListener('abort', () => {
      clearHeartbeat();
      if (connected) { connected = false; try { port.disconnect(); } catch { /* The sender may already have disconnected. */ } }
    }, { once: true });
    port.onDisconnect.addListener(() => { void chrome.runtime.lastError; connected = false; clearHeartbeat(); abort.abort(); });
    port.onMessage.addListener((message: unknown) => {
      if (!object(message)) return;
      if (message.type === 'cancel') { abort.abort(); clearHeartbeat(); return; }
      if (message.type === 'heartbeat') { if (started && !abort.signal.aborted) { heartbeat(); send({ type: 'heartbeat' }); } return; }
      if (message.type === 'review' && !started) {
        started = true;
        if (!only(message, ['type', 'request']) || !isQuestionReviewRequest(message.request)) {
          send({ type: 'error', error: '整卷复检数据无效、图片不完整或超出大小限制，未请求模型。' }); return;
        }
        const request = message.request;
        void (async () => {
          try {
            if (activeTabs.has(tabId)) throw new QuestionGenerationError('当前标签页已有答题或复检请求，请暂停后重试。');
            activeTabs.set(tabId, { abort, videoQuiz: false }); heartbeat();
            const result = await resolveQuestionReview(request, abort.signal,
              text => send({ type: 'progress', text }), text => send({ type: 'status', text }));
            send({ type: 'review-result', result });
          } catch (error) {
            send({ type: 'error', error: generationErrorMessage(error) });
          } finally {
            clearHeartbeat();
            if (activeTabs.get(tabId)?.abort === abort) activeTabs.delete(tabId);
          }
        })();
        return;
      }
      const videoQuiz = message.type === 'generate-video-quiz';
      const bestEffort = message.type === 'force-ai' || message.type === 'bank-lookup';
      if (started || (message.type !== 'generate' && !videoQuiz && !bestEffort)) return;
      started = true;
      if (!validatePreparedQuestion(message.prepared, bestEffort) || (bestEffort && !isSupportedContent(sender, 'chaoxing'))
          || (message.type === 'bank-lookup' && message.prepared.omittedImages?.length)
          || (videoQuiz
            ? !isSupportedContent(sender, 'chaoxing') || !only(message, ['type', 'prepared']) || !isStudyQuizQuestion(message.prepared)
            : !only(message, ['type', 'prepared', 'source', 'bypassCache']) || !['prefer-bank', 'bank', 'ai'].includes(String(message.source))
              || (message.bypassCache !== undefined && typeof message.bypassCache !== 'boolean'))) {
        send({ type: 'error', error: '题目数据无效、图片不完整或超出大小限制，未请求题库或模型。' }); return;
      }
      const prepared = message.prepared;
      const source = message.source as AnswerSourceMode;
      const bypassCache = message.bypassCache === true;
      void (async () => {
        try {
          if (activeTabs.has(tabId)) throw new QuestionGenerationError('当前标签页已有答题请求，请暂停后重试。');
          activeTabs.set(tabId, { abort, videoQuiz }); heartbeat();
          const onStatus = (text: string) => send({ type: 'status', text });
          const result = videoQuiz ? await generateAiQuestion(prepared, abort.signal, () => {}, onStatus, true)
            : await resolveQuestionAnswer(prepared, source, abort.signal, text => send({ type: 'progress', text }), onStatus, message.type as AnswerGenerationMode, bypassCache);
          send({ type: 'result', result });
        } catch (error) {
          send({ type: 'error', error: generationErrorMessage(error) });
        } finally {
          clearHeartbeat();
          if (activeTabs.get(tabId)?.abort === abort) activeTabs.delete(tabId);
        }
      })();
    });
  });
}
