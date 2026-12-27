import type { ShellStatusTone, WorkspaceContext, WorkspaceView } from '../workspace-registry';
import type { Settings } from '../toolbox-settings/types';
import type { ZjoocStudyPhase } from './types';

const phaseLabels: Record<ZjoocStudyPhase, string> = {
  disabled: '未启用', unsupported: '等待课程', waiting: '等待页面', running: '学习中',
  confirming: '等待确认', paused: '已暂停', complete: '处理结束',
};

function phaseTone(phase: ZjoocStudyPhase, enabled: boolean): ShellStatusTone {
  if (!enabled) return 'warning';
  if (phase === 'running' || phase === 'confirming' || phase === 'complete') return 'active';
  if (phase === 'paused') return 'warning';
  return 'neutral';
}

function shouldShowZjoocBanner(phase: ZjoocStudyPhase, message: string): boolean {
  if (!message) return false;
  if (phase === 'unsupported' || phase === 'complete') return true;
  if (phase === 'paused') return !/^自动学习已暂停(?:，点击继续可恢复)?。$/.test(message);
  return /失败|无法|手动|需要|请/.test(message);
}

/** The controller owns playback, navigation and completion; this view only exposes public state. */
export function createZjoocStudyView(context: WorkspaceContext): WorkspaceView {
  const controller = context.zjoocStudy;
  if (!controller) throw new Error('Missing Zjooc study controller');
  const listeners = new AbortController();
  const root = document.createElement('section');
  root.className = 'feature-view zjooc-study-view';
  root.setAttribute('aria-label', '浙学章节学习');
  root.innerHTML = `
    <div class="cx-hero zjooc-progress">
      <div class="cx-hero-top">
        <div class="cx-hero-copy">
          <p class="cx-hero-sub zjooc-project" hidden></p>
          <p class="cx-hero-title zjooc-chapter">等待识别当前小节</p>
          <p class="cx-hero-sub zjooc-resource" hidden></p>
          <p class="cx-hero-sub zjooc-count"></p>
        </div>
        <div class="cx-hero-inline-actions">
          <button class="button compact primary" type="button" data-zjooc-action="start">开始学习</button>
          <button class="button compact" type="button" data-zjooc-action="stop" hidden>暂停</button>
        </div>
      </div>
      <p class="cx-banner zjooc-message" role="status" aria-live="polite" aria-atomic="true" hidden></p>
    </div>
    <label class="setting-row zjooc-enable" title="自动静音播放，使用平台最高倍速确认课件学习">
      <span class="setting-title">进页自动学习</span>
      <input type="checkbox" role="switch" class="switch" aria-label="启用浙学自动学习" disabled>
    </label>
    <details class="cx-disclosure zjooc-pending" hidden><summary></summary><div class="cx-disclosure-body"><ul></ul></div></details>
    <details class="cx-disclosure zjooc-skipped" hidden><summary></summary><div class="cx-disclosure-body"><ul></ul></div></details>
  `;
  const find = <T extends HTMLElement>(selector: string): T => root.querySelector<T>(selector)!;
  const enable = find<HTMLInputElement>('.zjooc-enable input');
  const project = find<HTMLElement>('.zjooc-project');
  const chapter = find<HTMLElement>('.zjooc-chapter');
  const resource = find<HTMLElement>('.zjooc-resource');
  const message = find<HTMLElement>('.zjooc-message');
  const count = find<HTMLElement>('.zjooc-count');
  const start = find<HTMLButtonElement>('[data-zjooc-action="start"]');
  const stop = find<HTMLButtonElement>('[data-zjooc-action="stop"]');
  const pending = find<HTMLDetailsElement>('.zjooc-pending');
  const pendingSummary = find<HTMLElement>('.zjooc-pending summary');
  const pendingList = find<HTMLElement>('.zjooc-pending ul');
  const skipped = find<HTMLDetailsElement>('.zjooc-skipped');
  const skippedSummary = find<HTMLElement>('.zjooc-skipped summary');
  const skippedList = find<HTMLElement>('.zjooc-skipped ul');

  let settings = context.getSettings();
  let state = controller.getState();
  let saving = false;
  let localSaving = false;
  let localError = '';
  let disposed = false;
  let pendingEnableStart = false;
  let enableRequest = 0;
  let renderedPending = '';
  let renderedSkipped = '';

  function startAfterEnable(): void {
    if (!pendingEnableStart || disposed || saving || localSaving) return;
    const current = context.getSettings();
    if (current && !current.enabled) pendingEnableStart = false;
    if (!current?.enabled || !current.features['zjooc-study']) return;
    pendingEnableStart = false;
    controller!.start();
  }

  function renderReasons(list: HTMLElement, reasons: string[]): void {
    list.replaceChildren(...reasons.map(reason => {
      const item = document.createElement('li');
      item.textContent = reason;
      return item;
    }));
  }

  function render(): void {
    if (disposed) return;
    const enabled = Boolean(settings?.enabled && settings.features['zjooc-study']);
    enable.checked = Boolean(settings?.features['zjooc-study']);
    enable.disabled = !settings?.enabled || saving || localSaving;
    project.textContent = state.projectTitle;
    project.hidden = !state.projectTitle;
    const chapterTitle = state.chapterTitle || '等待识别当前小节';
    chapter.textContent = chapterTitle;
    chapter.title = chapterTitle;
    const taskParts = [state.resourceTitle ? state.resourceTitle : '', state.playbackRate !== undefined ? `${state.playbackRate} 倍速` : ''].filter(Boolean);
    resource.textContent = taskParts.join(' · ');
    resource.hidden = !resource.textContent;
    count.textContent = `已确认 ${state.completed} · 待确认 ${state.pendingConfirmation.length} · 需手动 ${state.skipped.length}`;
    const rawMessage = localError || (!settings || !settings.enabled ? ''
      : !enabled ? '开启下方「进页自动学习」后，将自动学习未完成小节。' : state.message);
    const showMessage = Boolean(localError || (!enabled && settings?.enabled) || shouldShowZjoocBanner(state.phase, state.message));
    message.textContent = rawMessage;
    message.dataset.kind = localError ? 'error' : state.phase === 'complete' ? 'success' : 'info';
    message.hidden = !rawMessage || !showMessage;
    start.hidden = state.running;
    start.disabled = !enabled || saving || localSaving || state.phase === 'unsupported';
    start.textContent = state.phase === 'paused' ? '继续学习' : state.phase === 'complete' ? '重新检查' : '开始学习';
    stop.hidden = !state.running;

    pending.hidden = state.pendingConfirmation.length === 0;
    pendingSummary.textContent = `待平台确认 ${state.pendingConfirmation.length} 项`;
    const pendingSignature = JSON.stringify(state.pendingConfirmation);
    if (pendingSignature !== renderedPending) {
      renderedPending = pendingSignature;
      renderReasons(pendingList, state.pendingConfirmation);
    }

    skipped.hidden = state.skipped.length === 0;
    skippedSummary.textContent = `需手动 ${state.skipped.length} 项 · 处理后继续`;
    const signature = JSON.stringify(state.skipped);
    if (signature !== renderedSkipped) {
      renderedSkipped = signature;
      renderReasons(skippedList, state.skipped);
    }

    context.setShellStatus?.({
      badge: phaseLabels[state.phase],
      tone: phaseTone(state.phase, enabled),
      detail: !enabled ? '进页自动学习已关闭'
        : state.playbackRate !== undefined ? `${state.playbackRate} 倍速`
          : `已确认 ${state.completed} 项`,
      running: state.running,
    });
  }

  enable.addEventListener('change', () => {
    if (saving || localSaving || !settings?.enabled) { render(); return; }
    const enabled = enable.checked;
    const request = ++enableRequest;
    pendingEnableStart = false;
    localSaving = true;
    localError = '';
    render();
    void context.saveSettings(current => ({ ...current, features: { ...current.features, 'zjooc-study': enabled } }))
      .then(() => {
        if (disposed || request !== enableRequest) return;
        settings = context.getSettings();
        pendingEnableStart = enabled;
      })
      .catch(() => { localError = '自动学习开关保存失败，请重试。'; })
      .finally(() => { localSaving = false; startAfterEnable(); render(); });
  }, { signal: listeners.signal });

  start.addEventListener('click', () => {
    if (start.disabled || disposed) return;
    enableRequest++;
    pendingEnableStart = false;
    localError = '';
    controller.start(state.phase === 'complete');
  }, { signal: listeners.signal });

  stop.addEventListener('click', () => { enableRequest++; pendingEnableStart = false; localError = ''; controller.stop(); }, { signal: listeners.signal });
  const unsubscribe = controller.subscribe(value => { state = value; render(); });
  render();
  return {
    element: root,
    update(value: Settings | undefined, savingSettings: boolean) {
      settings = value;
      saving = savingSettings;
      if (value && !value.enabled) { enableRequest++; pendingEnableStart = false; }
      startAfterEnable();
      render();
    },
    refresh() { state = controller.getState(); startAfterEnable(); render(); },
    dispose() { disposed = true; enableRequest++; pendingEnableStart = false; unsubscribe(); listeners.abort(); root.remove(); },
  };
}
