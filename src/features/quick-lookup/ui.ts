import type { SettingsSection } from '../../platform/settings-navigation';
import type { Settings } from '../toolbox-settings/types';
import type { WorkspaceView } from '../workspace-registry';
import { runQuickLookup } from './client';
import type { QuickLookupResult, QuickLookupSource } from './types';

export interface QuickLookupViewDependencies {
  openSettings(section?: SettingsSection): Promise<void>;
  lookup?: typeof runQuickLookup;
}

const sourceLabels: Record<QuickLookupResult['source'], string> = {
  'local-bank': '本地题库',
  bank: '言溪题库',
  'bank-ai': '言溪 AI',
  ai: 'AI 参考',
  none: '未命中',
};

function isEditableTarget(element: Element | null): boolean {
  if (!element) return false;
  if (element.closest('#cx-toolbox-root, [data-cx-toolbox]')) return true;
  const tag = element.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return (element as HTMLElement).isContentEditable === true;
}

export function createQuickLookupView(dependencies: QuickLookupViewDependencies): WorkspaceView {
  const lookup = dependencies.lookup ?? runQuickLookup;
  const listeners = new AbortController();
  const { signal } = listeners;
  const root = document.createElement('section');
  root.className = 'feature-view quick-lookup-view';
  root.setAttribute('aria-label', '快速查题');
  root.innerHTML = `
    <div class="cx-card">
      <div class="quick-lookup-head">
        <label class="cx-group-title" for="cx-quick-lookup-input">题目内容</label>
        <span class="quick-lookup-shortcut">Ctrl + Enter 查询</span>
      </div>
      <textarea id="cx-quick-lookup-input" class="quick-lookup-input" maxlength="4000" spellcheck="false" placeholder="粘贴题干或选项；也可开启下方「划词填入」后在网页选中文字"></textarea>
      <div class="quick-lookup-controls">
        <label class="switch-label"><input type="checkbox" role="switch" class="switch" data-lookup-selection aria-label="划词自动填入"><span>划词填入</span></label>
        <select class="quick-lookup-source" aria-label="查题来源">
          <option value="auto">自动（本地 → 言溪 → AI）</option>
          <option value="local">仅本地题库</option>
          <option value="bank">仅言溪题库</option>
          <option value="ai">仅 AI</option>
        </select>
      </div>
      <div class="cx-hero-actions">
        <button class="button primary" type="button" data-lookup-action="search">查询答案</button>
        <button class="button" type="button" data-lookup-action="stop" hidden>停止查询</button>
        <button class="button compact" type="button" data-lookup-action="clear">清空</button>
      </div>
    </div>
    <div class="cx-banner quick-lookup-status" role="status" aria-live="polite" hidden>
      <span></span>
      <div class="quick-lookup-config-links" hidden>
        <button class="text-button" type="button" data-lookup-settings="question-bank">言溪设置</button>
        <button class="text-button" type="button" data-lookup-settings="api">AI 设置</button>
      </div>
    </div>
    <section class="cx-card muted quick-lookup-result" aria-label="查题结果" hidden>
      <div class="quick-lookup-result-head">
        <span class="phase-badge" data-lookup-source-badge></span>
        <button class="button compact" type="button" data-lookup-action="copy">复制答案</button>
      </div>
      <pre class="quick-lookup-answer"></pre>
      <div class="quick-lookup-tags" hidden></div>
      <div class="quick-lookup-matches" hidden></div>
    </section>
    <p class="editor-hint">仅查询参考答案，不会修改当前网页；划词只填入输入框，需手动点击查询才会联网。</p>
  `;

  const find = <T extends HTMLElement>(selector: string): T => root.querySelector<T>(selector)!;
  const input = find<HTMLTextAreaElement>('.quick-lookup-input');
  const selectionToggle = find<HTMLInputElement>('[data-lookup-selection]');
  const sourceSelect = find<HTMLSelectElement>('.quick-lookup-source');
  const searchButton = find<HTMLButtonElement>('[data-lookup-action="search"]');
  const stopButton = find<HTMLButtonElement>('[data-lookup-action="stop"]');
  const clearButton = find<HTMLButtonElement>('[data-lookup-action="clear"]');
  const statusBanner = find<HTMLElement>('.quick-lookup-status');
  const statusText = statusBanner.querySelector<HTMLElement>('span')!;
  const configLinks = find<HTMLElement>('.quick-lookup-config-links');
  const bankLink = find<HTMLButtonElement>('[data-lookup-settings="question-bank"]');
  const aiLink = find<HTMLButtonElement>('[data-lookup-settings="api"]');
  const resultCard = find<HTMLElement>('.quick-lookup-result');
  const sourceBadge = find<HTMLElement>('[data-lookup-source-badge]');
  const copyButton = find<HTMLButtonElement>('[data-lookup-action="copy"]');
  const answerPre = find<HTMLElement>('.quick-lookup-answer');
  const tagsEl = find<HTMLElement>('.quick-lookup-tags');
  const matchesEl = find<HTMLElement>('.quick-lookup-matches');

  let settings: Settings | undefined;
  let saving = false;
  let running = false;
  let disposed = false;
  let currentAbort: AbortController | undefined;
  let selectionTimer: ReturnType<typeof setTimeout> | undefined;
  let lastAnswerText = '';
  let statusMessage = '';
  let statusKind: 'info' | 'success' | 'warning' | 'error' = 'info';
  let missingConfig: QuickLookupResult['missingConfig'];

  function isActiveAndVisible(): boolean {
    return !disposed && root.isConnected && !root.closest('[hidden]');
  }

  function setStatus(text: string, kind: typeof statusKind = 'info', missing?: QuickLookupResult['missingConfig']): void {
    statusMessage = text;
    statusKind = kind;
    missingConfig = missing;
    render();
  }

  function render(): void {
    if (disposed) return;
    const enabled = Boolean(settings?.enabled);
    input.disabled = !enabled || running || saving;
    selectionToggle.disabled = !enabled || saving;
    sourceSelect.disabled = !enabled || running || saving;
    searchButton.hidden = running;
    searchButton.disabled = !enabled || saving || input.value.trim().length < 2;
    stopButton.hidden = !running;
    clearButton.disabled = running || (!input.value && !lastAnswerText && !statusMessage);

    statusBanner.hidden = !statusMessage;
    statusBanner.dataset.kind = statusKind;
    statusText.textContent = statusMessage;
    configLinks.hidden = !missingConfig;
    bankLink.hidden = missingConfig !== 'bank' && missingConfig !== 'any';
    aiLink.hidden = missingConfig !== 'ai' && missingConfig !== 'any';

    copyButton.disabled = !lastAnswerText.trim();
  }

  function renderMatches(result: QuickLookupResult): void {
    matchesEl.replaceChildren();
    if (!result.matches?.length) {
      matchesEl.hidden = true;
      return;
    }
    for (const [index, item] of result.matches.entries()) {
      const details = document.createElement('details');
      details.className = 'cx-disclosure';
      const summary = document.createElement('summary');
      summary.textContent = `原题 ${index + 1}${item.exact ? '（精确匹配）' : ''} · ${item.stem.slice(0, 32)}`;
      const body = document.createElement('div');
      body.className = 'cx-disclosure-body quick-lookup-match-body';
      const stemP = document.createElement('p');
      stemP.textContent = item.stem;
      const ansPre = document.createElement('pre');
      ansPre.textContent = item.answer;
      body.append(stemP, ansPre);
      details.append(summary, body);
      matchesEl.append(details);
    }
    matchesEl.hidden = false;
  }

  function stop(): void {
    currentAbort?.abort();
    currentAbort = undefined;
    running = false;
  }

  async function search(): Promise<void> {
    if (running || !settings?.enabled || disposed) return;
    const query = input.value.trim();
    if (query.length < 2) {
      setStatus('请输入至少 2 个字的题目内容。', 'warning');
      return;
    }
    stop();
    const abort = new AbortController();
    currentAbort = abort;
    running = true;
    lastAnswerText = '';
    resultCard.hidden = true;
    tagsEl.hidden = true;
    matchesEl.hidden = true;
    setStatus('正在查询…', 'info');
    try {
      const source = sourceSelect.value as QuickLookupSource;
      const result = await lookup(
        query,
        source,
        abort.signal,
        (text) => {
          if (currentAbort !== abort || disposed) return;
          lastAnswerText = text;
          resultCard.hidden = false;
          sourceBadge.textContent = '生成中';
          sourceBadge.dataset.tone = 'active';
          answerPre.textContent = text;
          render();
        },
        (message) => {
          if (currentAbort !== abort || disposed) return;
          setStatus(message, 'info');
        },
      );
      if (currentAbort !== abort || disposed) return;
      if (result.status === 'found') {
        lastAnswerText = result.answerText;
        resultCard.hidden = false;
        sourceBadge.textContent = sourceLabels[result.source];
        sourceBadge.dataset.tone = 'active';
        answerPre.textContent = result.answerText;
        tagsEl.textContent = result.tags?.map(tag => tag.text).join(' · ') ?? '';
        tagsEl.hidden = !tagsEl.textContent;
        renderMatches(result);
        setStatus(result.message || '查询完成。', 'success');
      } else {
        resultCard.hidden = true;
        setStatus(result.message || '未找到可用答案。', 'warning', result.missingConfig);
      }
    } catch (error) {
      if (currentAbort !== abort || disposed) return;
      if (error instanceof Error && error.name === 'AbortError') {
        setStatus('已停止查询。', 'info');
      } else {
        setStatus(error instanceof Error ? error.message : '查题失败，请重试。', 'error');
      }
    } finally {
      if (currentAbort === abort) {
        currentAbort = undefined;
        running = false;
        render();
      }
    }
  }

  function handleSelectionChange(): void {
    if (!selectionToggle.checked || running || !settings?.enabled || !isActiveAndVisible()) return;
    if (isEditableTarget(document.activeElement)) return;
    const selection = document.getSelection();
    if (!selection || selection.isCollapsed) return;
    const anchor = selection.anchorNode;
    const anchorEl = anchor?.nodeType === 1 ? anchor as Element : anchor?.parentElement ?? null;
    if (isEditableTarget(anchorEl)) return;
    const text = selection.toString().replace(/\s+/g, ' ').trim();
    if (text.length < 2 || text.length > 4000 || text === input.value.trim()) return;
    input.value = text;
    setStatus('已填入网页选中文字，确认后点击「查询答案」。', 'info');
  }

  const scheduleSelection = () => {
    clearTimeout(selectionTimer);
    if (!selectionToggle.checked) return;
    selectionTimer = setTimeout(handleSelectionChange, 300);
  };

  document.addEventListener('selectionchange', scheduleSelection, { signal });
  input.addEventListener('input', () => { render(); }, { signal });
  input.addEventListener('keydown', (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') {
      event.preventDefault();
      void search();
    }
  }, { signal });
  searchButton.addEventListener('click', () => { void search(); }, { signal });
  stopButton.addEventListener('click', () => { stop(); setStatus('已停止查询。', 'info'); }, { signal });
  clearButton.addEventListener('click', () => {
    if (running) return;
    input.value = '';
    lastAnswerText = '';
    resultCard.hidden = true;
    tagsEl.hidden = true;
    matchesEl.hidden = true;
    setStatus('');
  }, { signal });
  copyButton.addEventListener('click', () => {
    if (!lastAnswerText.trim()) return;
    void navigator.clipboard.writeText(lastAnswerText).then(() => {
      if (!disposed) setStatus('已复制参考答案。', 'success');
    }).catch(() => {
      if (!disposed) setStatus('自动复制失败，请手动选中结果文本复制。', 'warning');
    });
  }, { signal });
  for (const link of [bankLink, aiLink]) {
    link.addEventListener('click', () => {
      const section = link.dataset.lookupSettings as SettingsSection;
      void dependencies.openSettings(section).catch(() => setStatus('无法打开设置页，请从扩展菜单进入。', 'error'));
    }, { signal });
  }

  render();
  return {
    element: root,
    update(next, nextSaving) {
      settings = next;
      saving = nextSaving;
      if (!next?.enabled && running) {
        stop();
        setStatus('');
      } else {
        render();
      }
    },
    dispose() {
      disposed = true;
      clearTimeout(selectionTimer);
      stop();
      listeners.abort();
      root.remove();
    },
  };
}
