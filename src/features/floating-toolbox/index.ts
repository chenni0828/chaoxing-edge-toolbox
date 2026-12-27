import type { AiAnswerController } from '../ai-answer/types';
import type { ApiStatus } from '../api-settings/types';
import type { StudyController } from '../chapter-study/types';
import type { ZjoocStudyController } from '../zjooc-study/types';
import type { QuestionAnswerController } from '../question-answer/types';
import { getWorkspaces, resolveSceneWorkspace, workspaceStyles, type ShellStatus, type WorkspaceView } from '../workspace-registry';
import { getPlatform, type Platform } from '../../shared/sites';
import type { ExtractionResponse } from '../../shared/messages';
import type { Settings } from '../../shared/settings';
import type { SettingsSection } from '../../platform/settings-navigation';
import { observePageContext, pageToolsTitle, readPageContext } from '../../platform/page-context';
import { icon } from './icons';
import { TOOLBOX_LAYOUT } from './layout';
import { installFloatingContainer } from './container';
import { normalizeToolboxView, type ToolboxView, type ToolboxViewRequest, type UiSnapshot, type UiUpdate, type UiWriteResult } from './preferences';
import { toolboxStyles } from './styles';
import { PROJECT_HOMEPAGE_URL, PROJECT_NAME, PROJECT_SLUG } from '../update-check/types';

export interface FloatingPanelDependencies {
  getSettings(): Settings | undefined;
  saveSettings(update: (current: Settings) => Settings): Promise<void>;
  extract(): Promise<ExtractionResponse>;
  openSettings(section?: SettingsSection): Promise<void>;
  getApiStatus(): Promise<ApiStatus>;
  platform?: Platform;
  ai?: AiAnswerController;
  questionAnswer?: QuestionAnswerController;
  study?: StudyController;
  zjoocStudy?: ZjoocStudyController;
  loadUiPreferences(): Promise<UiSnapshot>;
  saveUiPreferences(value: UiUpdate): Promise<UiWriteResult>;
  version: string;
}

export interface FloatingPanelController {
  update(settings: Settings): void;
  updatePreferences(preferences: UiSnapshot): void;
  open(view?: ToolboxViewRequest): void;
  dispose(): void;
}

let activePanel: FloatingPanelController | undefined;

/** Layout/navigation only. Each feature owns its own UI and transient data. */
export function installFloatingPanel(dependencies: FloatingPanelDependencies): FloatingPanelController {
  if (activePanel) return activePanel;
  const resolvedPlatform = dependencies.platform ?? getPlatform(location.href);
  if (!resolvedPlatform) return { update() {}, updatePreferences() {}, open() {}, dispose() {} };
  const platform = resolvedPlatform;
  const chaoxing = platform.id === 'chaoxing';
  const zjooc = platform.id === 'zjooc';
  const workspaces = getWorkspaces(platform.id);
  const listeners = new AbortController();
  const { signal } = listeners;
  const host = document.createElement('div');
  host.id = 'cx-toolbox-root';
  host.dataset.cxToolbox = 'floating';
  host.dataset.platform = platform.id;
  for (const [name, value] of Object.entries({
    all: 'initial', position: 'fixed', display: 'block', 'z-index': '2147483646',
    margin: '0', padding: '0', border: '0', transform: 'none', direction: 'ltr',
    'text-align': 'left', 'color-scheme': 'light',
    width: `min(${TOOLBOX_LAYOUT.compactWidth}px, calc(100vw - 24px))`,
    height: 'auto',
  })) host.style.setProperty(name, value, 'important');
  const shadow = host.attachShadow({ mode: 'closed' });
  const style = document.createElement('style');
  style.textContent = [toolboxStyles, workspaceStyles].join('\n');
  const root = document.createElement('div');
  root.innerHTML = `
    <section class="panel" role="region" aria-label="学习工具箱">
      <button class="floating-dot" data-action="restore" data-drag-handle type="button" aria-label="恢复工具箱，拖动可调整位置" title="点击恢复工具箱 · 拖动调整位置"><span aria-hidden="true"></span></button>
      <header class="header" data-drag-handle tabindex="0" aria-label="拖动工具箱，方向键移动，Home 复位位置" title="拖动标题栏 · 方向键移动 · Home 复位">
        <div class="brand">${icon('logo', 18)}<div class="header-copy"><h2 class="header-title">工具箱</h2><span class="compact-dot" data-compact-dot aria-hidden="true"></span><span class="header-platform"></span></div></div>
        <span class="drag-grip" aria-hidden="true">${icon('grip', 12)}</span>
        <div class="header-actions">
          ${chaoxing ? `<button class="icon-button" data-action="paste" type="button" title="允许粘贴" aria-label="切换允许粘贴" aria-pressed="false" disabled>${icon('paste', 14)}</button>` : ''}
          <button class="icon-button" data-action="settings" type="button" title="全局设置" aria-label="打开全局设置">${icon('settings', 14)}</button>
          <button class="icon-button" data-action="hide" type="button" aria-label="隐藏为小圆点" title="隐藏为小圆点，任务继续运行">${icon('hide', 14)}</button>
          <button class="icon-button" data-action="toggle" type="button" aria-controls="cx-toolbox-workspace" aria-expanded="false" aria-label="展开工具箱" title="展开工具箱">${icon('expand', 14)}</button>
        </div>
      </header>
      <div class="drawer">
        <div class="status-bar" hidden>
          <div class="status-meta"><span class="phase-badge" data-status role="status" aria-live="polite">正在读取…</span><span class="status-detail" data-status-detail hidden></span></div>
          <label class="switch-label"><span>启用</span><input type="checkbox" role="switch" class="switch" data-setting="enabled" aria-label="启用工具箱" disabled></label>
        </div>
        <div class="body" id="cx-toolbox-workspace" hidden>
          <div class="cx-banner cx-paused-banner" data-kind="warning" data-paused-banner hidden><span>工具箱已暂停，开启后恢复当前页功能。</span><button class="button compact primary" data-action="enable-master" type="button">立即启用</button></div>
          <div data-workspaces></div>
          <p class="shell-message" role="status" aria-live="polite" hidden></p>
          <footer class="footer"><div class="footer-meta"><div class="footer-brand-row"><a class="footer-brand" href="${PROJECT_HOMEPAGE_URL}" target="_blank" rel="noopener noreferrer" title="打开 ${PROJECT_SLUG} GitHub 首页">${icon('github', 11)}<span>${PROJECT_SLUG}</span></a><span class="footer-version"></span></div><p class="privacy-note">题目与回答仅保留在本页内存。</p></div><button class="icon-button" data-action="reset" type="button" title="复位位置" aria-label="复位工具箱位置">${icon('reset', 14)}</button></footer>
        </div>
        <div class="mini"><p class="mini-notice" role="status" aria-live="polite" hidden></p></div>
      </div>
    </section>`;
  shadow.append(style, root);
  const find = <T extends HTMLElement>(selector: string): T => {
    const value = root.querySelector<T>(selector);
    if (!value) throw new Error(`Missing toolbox element: ${selector}`);
    return value;
  };
  const header = find<HTMLElement>('.header');
  const headerTitle = find<HTMLElement>('.header-title');
  const headerPlatform = find<HTMLElement>('.header-platform');
  const compactDot = find<HTMLElement>('[data-compact-dot]');
  const panel = find<HTMLElement>('.panel');
  const drawer = find<HTMLElement>('.drawer');
  const statusBar = find<HTMLElement>('.status-bar');
  const body = find<HTMLElement>('.body');
  const mini = find<HTMLElement>('.mini');
  const toggle = find<HTMLButtonElement>('[data-action="toggle"]');
  const dot = find<HTMLButtonElement>('.floating-dot');
  const master = find<HTMLInputElement>('[data-setting="enabled"]');
  const enableMasterButton = find<HTMLButtonElement>('[data-action="enable-master"]');
  const pausedBanner = find<HTMLElement>('[data-paused-banner]');
  const pasteShortcut = root.querySelector<HTMLButtonElement>('[data-action="paste"]');
  const statusBadge = find<HTMLElement>('[data-status]');
  const statusDetail = find<HTMLElement>('[data-status-detail]');
  const notice = find<HTMLElement>('.shell-message');
  const miniNotice = find<HTMLElement>('.mini-notice');
  const footerVersion = find<HTMLElement>('.footer-version');
  const privacyNote = find('.privacy-note');
  headerPlatform.textContent = platform.label;
  find('.panel').setAttribute('aria-label', `${PROJECT_NAME} · ${platform.label}`);
  footerVersion.textContent = `v${dependencies.version}`;
  footerVersion.title = `${PROJECT_NAME} (${PROJECT_SLUG}) v${dependencies.version}`;

  let settings = dependencies.getSettings();
  let minimized = true;
  let pageContext = readPageContext(document);
  let activeView = resolveSceneWorkspace(platform.id, pageContext);
  let saving = false;
  let disposed = false;
  let settingsRevision = 0;
  let observer: MutationObserver | undefined;
  let renderedMinimized: boolean | undefined;
  let renderedView: ToolboxView | undefined;
  let drawerAnimation: Animation | undefined;
  let shellStatus: ShellStatus | undefined;

  function tell(text: string, error = false): void {
    if (disposed) return;
    notice.textContent = text;
    notice.dataset.kind = error ? 'error' : 'success';
    notice.hidden = !text;
    miniNotice.textContent = text;
    miniNotice.style.color = error ? '#b91c1c' : '#0f766e';
    miniNotice.hidden = !text;
  }

  function syncCompactIndicator(label: string, tone: string, running: boolean): void {
    compactDot.dataset.tone = tone;
    compactDot.dataset.running = String(running);
    dot.title = `点击恢复工具箱（${label}）· 拖动调整位置`;
  }

  function renderStatusBar(): void {
    if (disposed) return;
    if (saving) {
      statusBadge.textContent = '正在保存…';
      statusBadge.dataset.tone = 'neutral';
      statusDetail.textContent = '';
      statusDetail.hidden = true;
      syncCompactIndicator('正在保存', 'neutral', false);
      return;
    }
    if (!settings) {
      statusBadge.textContent = '读取设置…';
      statusBadge.dataset.tone = 'neutral';
      statusDetail.textContent = '';
      statusDetail.hidden = true;
      syncCompactIndicator('读取设置', 'neutral', false);
      return;
    }
    if (!settings.enabled) {
      statusBadge.textContent = '已暂停';
      statusBadge.dataset.tone = 'warning';
      statusDetail.textContent = '工具箱总开关已关闭';
      statusDetail.hidden = false;
      syncCompactIndicator('工具箱已暂停', 'warning', false);
      return;
    }
    const label = shellStatus?.badge || '已开启';
    const tone = shellStatus?.tone || 'active';
    const running = Boolean(shellStatus?.running);
    statusBadge.textContent = label;
    statusBadge.dataset.tone = tone;
    const detail = shellStatus?.detail?.trim() || '';
    statusDetail.textContent = detail;
    statusDetail.title = detail;
    statusDetail.hidden = !detail;
    syncCompactIndicator(label, tone, running);
  }

  function setShellStatus(next: ShellStatus | undefined): void {
    shellStatus = next;
    renderStatusBar();
  }

  async function saveSettings(update: (current: Settings) => Settings): Promise<void> {
    if (!settings || saving || disposed) throw new Error('设置暂未就绪，请稍后重试。');
    const previous = settings;
    const startRevision = settingsRevision;
    settings = update(settings);
    saving = true;
    tell('');
    render();
    try {
      await dependencies.saveSettings(update);
      settings = dependencies.getSettings() ?? settings;
      tell('设置已保存。');
    } catch (error) {
      if (settingsRevision === startRevision) settings = previous;
      tell('设置保存失败，已保留原设置。', true);
      throw error;
    } finally { saving = false; render(); }
  }

  const views = new Map<ToolboxView, WorkspaceView>();
  let renderedContext = pageContext;
  function ensureView(): WorkspaceView {
    if (renderedContext !== pageContext || !views.has(activeView)) {
      for (const view of views.values()) view.dispose();
      views.clear();
      shellStatus = undefined;
      const workspace = workspaces.find(value => value.id === activeView)!;
      const view = workspace.create({
        getSettings: () => settings, saveSettings, extract: dependencies.extract,
        getApiStatus: dependencies.getApiStatus, openSettings: dependencies.openSettings,
        setShellStatus,
        ai: dependencies.ai, questionAnswer: dependencies.questionAnswer, study: dependencies.study, zjoocStudy: dependencies.zjoocStudy,
      }, pageContext);
      view.element.id = `cx-view-${activeView}`;
      views.set(activeView, view);
      renderedContext = pageContext;
      find('[data-workspaces]').append(view.element);
    }
    return views.get(activeView)!;
  }

  const container = installFloatingContainer({
    host, surface: find('.panel'), content: drawer,
    handles: [...root.querySelectorAll<HTMLElement>('[data-drag-handle]')],
    persistence: { read: dependencies.loadUiPreferences, write: dependencies.saveUiPreferences },
    onModeChange(value) {
      const opening = minimized && !value;
      minimized = value; render();
      if (opening) views.get(activeView)?.refresh?.();
    },
    onError: message => tell(message, true),
  });

  function currentSceneTitle(): string {
    const descriptor = workspaces.find(workspace => workspace.id === activeView);
    return descriptor?.titleOnPage?.(pageContext) ?? descriptor?.title ?? pageToolsTitle(pageContext);
  }

  function render(): void {
    if (disposed) return;
    const modeChanged = renderedMinimized !== undefined && renderedMinimized !== minimized;
    const viewChanged = renderedView !== activeView;
    const sceneTitle = currentSceneTitle();
    headerTitle.textContent = minimized
      ? (pageContext === 'chaoxing-home' ? PROJECT_NAME : sceneTitle)
      : PROJECT_NAME;
    headerTitle.title = `${PROJECT_NAME} (${PROJECT_SLUG}) · ${sceneTitle} · v${dependencies.version}`;
    headerPlatform.textContent = pageContext === 'chaoxing-home'
      ? '学习通首页'
      : zjooc ? `浙学 · ${sceneTitle}` : sceneTitle;
    headerPlatform.title = `${platform.label} · ${sceneTitle}`;
    statusBar.hidden = minimized;
    body.hidden = minimized;
    mini.hidden = !minimized;
    if (renderedMinimized !== minimized) {
      toggle.innerHTML = icon(minimized ? 'expand' : 'minimize', 14);
      toggle.setAttribute('aria-expanded', String(!minimized));
      toggle.setAttribute('aria-label', minimized ? '展开工具箱' : '缩小工具箱');
      toggle.title = minimized ? '展开工具箱' : '缩小为单行工具栏';
    }
    renderedMinimized = minimized;
    master.checked = Boolean(settings?.enabled);
    master.disabled = !settings || saving;
    pausedBanner.hidden = !settings || settings.enabled;
    enableMasterButton.disabled = !settings || saving;
    if (pasteShortcut) {
      const pasteActive = Boolean(settings?.enabled && settings.features['allow-paste']);
      pasteShortcut.disabled = !settings?.enabled || saving;
      pasteShortcut.setAttribute('aria-pressed', String(pasteActive));
      pasteShortcut.title = pasteActive ? '允许粘贴：已开启（点击关闭）' : '允许粘贴：已关闭（点击开启）';
    }
    if (zjooc) {
      privacyNote.textContent = pageContext === 'zjooc-test'
        ? '题目与回答默认留在本页内存。'
        : pageContext === 'zjooc-review'
          ? '确认存入后保存在本机题库。'
          : '完成情况以平台标记为准。';
    } else {
      privacyNote.textContent = pageContext === 'chapter'
        ? '完成情况以平台标记为准。'
        : '题目与回答仅留在本页内存。';
    }
    const view = ensureView();
    view.updatePage?.(pageContext);
    view.update(settings, saving);
    renderStatusBar();
    if (viewChanged) body.scrollTop = 0;
    renderedView = activeView;
    if (modeChanged) {
      drawerAnimation?.cancel();
      if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches && typeof drawer.animate === 'function') {
        drawerAnimation = drawer.animate([
          { opacity: 0, transform: 'translateY(-4px)' },
          { opacity: 1, transform: 'translateY(0)' },
        ], { duration: 160, easing: 'cubic-bezier(0.2, 0.7, 0.2, 1)' });
      }
    }
  }

  function open(view?: ToolboxViewRequest, focus = true): void {
    if (disposed || !platform) return;
    const requested = normalizeToolboxView(view);
    activeView = resolveSceneWorkspace(platform.id, pageContext, requested);
    mount();
    render();
    if (view === 'question-extract' || (requested === 'page-tools' && activeView !== 'page-tools')) {
      views.get(activeView)?.activateSection?.('extract');
    }
    const alreadyOpen = !minimized;
    container.setHidden(false);
    container.setMode(false);
    if (alreadyOpen) views.get(activeView)?.refresh?.();
    if (focus) header.focus({ preventScroll: true });
  }

  function minimize(): void {
    container.setMode(true);
    toggle.focus({ preventScroll: true });
  }

  function togglePaste(): void {
    if (!chaoxing || !settings?.enabled || saving) return;
    void saveSettings((current) => ({ ...current, features: { ...current.features, 'allow-paste': !current.features['allow-paste'] } })).catch(() => undefined);
  }

  root.addEventListener('click', (event) => {
    if (!(event.target instanceof Element)) return;
    const target = event.target.closest<HTMLButtonElement>('button');
    if (!target || target.disabled) return;
    if (target.dataset.action === 'hide') { container.setHidden(true); dot.focus({ preventScroll: true }); }
    if (target.dataset.action === 'restore') { container.setHidden(false); header.focus({ preventScroll: true }); }
    if (target.dataset.action === 'toggle') { if (minimized) open(); else minimize(); }
    if (target.dataset.action === 'reset') container.resetPosition();
    if (target.dataset.action === 'paste') togglePaste();
    if (target.dataset.action === 'enable-master') {
      void saveSettings((current) => ({ ...current, enabled: true })).catch(() => undefined);
    }
    if (target.dataset.action === 'settings') {
      void dependencies.openSettings('features').catch(() => tell('无法打开全局设置，请重新加载扩展。', true));
    }
  }, { signal });

  master.addEventListener('change', () => {
    const enabled = master.checked;
    void saveSettings((current) => ({ ...current, enabled })).catch(() => undefined);
  }, { signal });

  root.addEventListener('keydown', (event) => {
    if (event.key === 'Escape' && !minimized) { event.preventDefault(); event.stopPropagation(); minimize(); }
  }, { signal });

  // Prevent scroll/touch gestures inside the floating panel from bubbling into host page listeners.
  const stopPropagation = (event: Event) => { event.stopPropagation(); };
  panel.addEventListener('wheel', stopPropagation, { passive: true, signal });
  panel.addEventListener('touchmove', stopPropagation, { passive: true, signal });

  window.addEventListener('popstate', () => {
    pageContext = readPageContext(document);
    activeView = resolveSceneWorkspace(platform.id, pageContext);
    render();
    if (!minimized) views.get(activeView)?.refresh?.();
  }, { signal });

  const unsubscribePage = observePageContext(document, (context) => {
    pageContext = context;
    activeView = resolveSceneWorkspace(platform.id, pageContext);
    render();
    if (!minimized) views.get(activeView)?.refresh?.();
  });

  function mount(): void {
    if (disposed || host.isConnected || !document.body) return;
    document.body.append(host);
    observer?.disconnect();
    render();
    container.layout();
  }

  const controller: FloatingPanelController = {
    update(value) { if (!disposed) { settingsRevision += 1; settings = value; render(); if (!minimized) views.get(activeView)?.refresh?.(); } },
    updatePreferences(value) {
      if (disposed) return;
      container.applySnapshot(value);
    },
    open,
    dispose() {
      if (disposed) return;
      disposed = true;
      listeners.abort();
      observer?.disconnect();
      unsubscribePage();
      drawerAnimation?.cancel();
      container.dispose();
      for (const view of views.values()) view.dispose();
      host.remove();
      if (activePanel === controller) activePanel = undefined;
    },
  };
  activePanel = controller;
  if (document.body) mount();
  else {
    observer = new MutationObserver(mount);
    observer.observe(document.documentElement ?? document, { childList: true, subtree: true });
    document.addEventListener('DOMContentLoaded', mount, { once: true, signal });
  }
  return controller;
}
