import type { ShellStatusTone, WorkspaceContext, WorkspaceView } from '../workspace-registry';
import { isFeatureEnabled, type Settings } from '../toolbox-settings/types';
import { answerSourceNotice, planAnswerSource } from '../question-answer/source-status';
import type { SettingsSection } from '../../platform/settings-navigation';
import { createSegmentedControl } from '../floating-toolbox/segmented';
import { STUDY_RATES, type StudyPhase, type StudyPreferences, type StudyTaskType } from './types';
import { readNotificationSettings, subscribeNotificationSettings, writeNotificationSettings } from './notification-client';
import type { StudyNotificationSettings } from './notifications';
import { createQuestionAnswerView } from '../question-answer/ui';
import { PROJECT_HOMEPAGE_URL } from '../update-check/types';

const phaseLabels: Record<StudyPhase, string> = {
  disabled: '未启用', unsupported: '暂不支持', waiting: '等待页面', running: '学习中',
  confirming: '确认完成', 'draft-review': '查看草稿', paused: '已暂停', complete: '学习结束', error: '需要处理',
  verification: '等待验证', recovering: '正在恢复', 'manual-play': '等待手动播放', 'video-quiz': '视频答题',
};

const taskLabels: Record<StudyTaskType, string> = {
  video: '视频 / 音频', courseware: 'PPT / 文档', 'audio-ppt': '带音频 PPT',
  book: '书籍阅读', hyperlink: '链接阅读', 'chapter-test': '章节测验',
};

function phaseTone(phase: StudyPhase, enabled: boolean): ShellStatusTone {
  if (!enabled) return 'warning';
  if (phase === 'error') return 'error';
  if (phase === 'running' || phase === 'confirming' || phase === 'recovering' || phase === 'complete') return 'active';
  if (phase === 'verification' || phase === 'manual-play' || phase === 'video-quiz' || phase === 'draft-review' || phase === 'paused') return 'warning';
  return 'neutral';
}

function shouldShowStudyBanner(phase: StudyPhase, message: string): boolean {
  if (!message) return false;
  if (phase === 'error' || phase === 'verification' || phase === 'manual-play' || phase === 'draft-review' || phase === 'video-quiz' || phase === 'unsupported' || phase === 'complete') {
    return true;
  }
  if (phase === 'paused') return !/^章节学习已暂停(?:，点击继续可恢复)?。$/.test(message);
  return /失败|跳过|降速|无法|异常|未支持|不支持|未确认|请检查|请手动/.test(message);
}

/** The view renders public controller state; all playback and navigation belong to the feature controller. */
export function createChapterStudyView(context: WorkspaceContext): WorkspaceView {
  const controller = context.study;
  if (!controller) throw new Error('当前网站不支持学习通章节学习。');
  const study = controller;
  let settings = context.getSettings();
  let state = study.getState();
  function manualAnswerOnly(): boolean {
    return !settings?.features['chapter-study'] || !(state.preferences.chapterAnswer ?? true);
  }

  const listeners = new AbortController();
  const { signal } = listeners;
  const root = document.createElement('section');
  root.className = 'feature-view chapter-study-view';
  root.setAttribute('aria-label', '章节学习');

  // Compact Hero Control Card (title/meta on left, primary control inline on right)
  const hero = document.createElement('div');
  hero.className = 'cx-hero study-progress';
  hero.innerHTML = `
    <div class="cx-hero-top">
      <div class="cx-hero-copy">
        <p class="cx-hero-title study-chapter">等待识别当前章节</p>
        <p class="cx-hero-sub study-meta"></p>
      </div>
      <div class="cx-hero-inline-actions study-actions">
        <button class="button compact primary" type="button" data-study-action="start">开始学习</button>
        <button class="button compact primary" type="button" data-study-action="enable-feature" hidden>启用学习</button>
        <button class="button compact" type="button" data-study-action="stop" hidden>暂停</button>
      </div>
    </div>
    <p class="cx-banner study-message" role="status" aria-live="polite" aria-atomic="true" hidden></p>
  `;

  // Source warning banner
  const sourceBanner = document.createElement('div');
  sourceBanner.className = 'cx-banner';
  sourceBanner.dataset.kind = 'warning';
  sourceBanner.hidden = true;
  sourceBanner.innerHTML = '<span></span><button class="text-button" type="button" data-study-open-settings>去设置</button>';

  // Tab 1: Progress & Playback
  const studyPanel = document.createElement('div');
  studyPanel.className = 'cx-tab-panel';
  studyPanel.innerHTML = `
    <section class="cx-card study-playback" aria-label="播放设置">
      <label class="cx-form-row" for="cx-study-rate"><span class="setting-title">播放倍速</span><select id="cx-study-rate"></select></label>
      <hr class="cx-divider">
      <label class="cx-form-row"><span class="setting-title">静音播放</span><input type="checkbox" role="switch" class="switch" data-study-muted aria-label="静音播放"></label>
      <hr class="cx-divider">
      <label class="cx-form-row" title="暂停或切换时自动继续播放"><span class="setting-title">自动续播</span><input type="checkbox" role="switch" class="switch" data-study-auto-resume aria-label="自动续播"></label>
      <p class="cx-banner study-rate-warning" id="cx-study-rate-warning" data-kind="warning" role="status" aria-live="polite" aria-atomic="true" hidden></p>
      <p class="study-preference-feedback" role="status" aria-live="polite" hidden></p>
    </section>
    <details class="cx-disclosure study-skipped" hidden><summary></summary><div class="cx-disclosure-body"><ul></ul></div></details>
  `;

  // Tab 2: Embedded Chapter Quiz
  const quizPanel = document.createElement('div');
  quizPanel.className = 'cx-tab-panel study-question-paper';
  const answerView = context.questionAnswer ? createQuestionAnswerView({
    answer: context.questionAnswer,
    openSettings: context.openSettings,
    title: '章节测验 · 题目与答案',
    scene: 'chapter-test',
    embedded: true,
    showRunActions: manualAnswerOnly,
    canRun: () => !state.running,
  }) : undefined;
  if (answerView) quizPanel.append(answerView.element);

  // Tab 3: Compact Settings (high-frequency inline rows + 2 collapsed disclosures)
  const settingsPanel = document.createElement('div');
  settingsPanel.className = 'cx-tab-panel';
  settingsPanel.innerHTML = `
    <section class="cx-card study-core-settings">
      <label class="cx-form-row study-enable" title="启用后进入章节详情自动学习，可随时暂停">
        <span class="setting-title">进页自动开始章节学习</span>
        <input type="checkbox" role="switch" class="switch" aria-label="启用章节学习" disabled>
      </label>
      <hr class="cx-divider">
      <label class="cx-form-row" title="刷课遇到章节测验时按以下策略自动处理">
        <span class="setting-title">章节测验自动答题</span>
        <input type="checkbox" role="switch" class="switch" data-study-chapter-answer aria-label="章节测验自动答题">
      </label>
      <div class="study-quiz-sub">
        <hr class="cx-divider">
        <label class="cx-form-row" for="cx-study-answer-source"><span class="setting-title">答案来源</span><select id="cx-study-answer-source"><option value="" disabled>请选择来源</option><option value="prefer-bank">言溪优先，AI 补充</option><option value="bank">仅言溪</option><option value="ai">仅 AI</option></select></label>
        <label class="cx-form-row" for="cx-study-chapter-answer-finish"><span class="setting-title">测验完成后</span><select id="cx-study-chapter-answer-finish" aria-describedby="cx-study-submit-reminder"><option value="save">暂存并继续（默认）</option><option value="submit">答齐后提交</option><option value="stay">停留检查</option></select></label>
        <label class="cx-form-row" title="开启会保留难题供回访；关闭则尽力补答，仍有空题就留页"><span class="setting-title">跳过无法识别题目</span><input type="checkbox" role="switch" class="switch" data-study-skip-unknown aria-label="跳过无法识别的题目"></label>
        <p class="cx-banner study-quiz-reminder" id="cx-study-submit-reminder" data-kind="warning" role="note" hidden></p>
      </div>
      <div class="study-answer-source" hidden>
        <p class="cx-banner study-source-status" role="status" aria-live="polite"></p>
        <div class="study-source-actions">
          <button class="button compact" type="button" data-study-alert-settings="question-bank" data-study-answer-settings="question-bank">言溪设置</button>
          <button class="button compact" type="button" data-study-alert-settings="api" data-study-answer-settings="api">AI 设置</button>
          <button class="button compact" type="button" data-study-alert-settings="features" data-study-answer-settings="features">功能设置</button>
          <button class="button compact" type="button" data-study-answer-recheck hidden>重新检查</button>
        </div>
      </div>
    </section>
    <details class="cx-disclosure study-flow-settings">
      <summary>流程与任务范围</summary>
      <div class="cx-disclosure-body">
        <label class="cx-form-row" for="cx-study-start-mode"><span class="setting-title">学习起点</span><select id="cx-study-start-mode"><option value="first-unfinished">首个未完成</option><option value="current-forward">当前节向后</option></select></label>
        <label class="cx-form-row" for="cx-study-advance-mode"><span class="setting-title">本节完成后</span><select id="cx-study-advance-mode"><option value="auto-next">自动下一节</option><option value="pause-after-chapter">暂停等待切节</option></select></label>
        <label class="cx-form-row" for="cx-study-video-quiz" title="视频内题目设置从下一个视频生效"><span class="setting-title">视频内题目</span><select id="cx-study-video-quiz"><option value="random">随机答题</option><option value="answer">AI 优先，错后随机</option><option value="ignore">忽略</option></select></label>
        <hr class="cx-divider">
        <label class="cx-form-row"><span class="setting-title">视频 / 音频</span><input type="checkbox" role="switch" class="switch" data-study-enable-media aria-label="自动学习视频与音频"></label>
        <label class="cx-form-row"><span class="setting-title">课件 / PDF / 书籍</span><input type="checkbox" role="switch" class="switch" data-study-enable-courseware aria-label="自动学习课件与书籍"></label>
        <label class="cx-form-row"><span class="setting-title">链接阅读</span><input type="checkbox" role="switch" class="switch" data-study-enable-hyperlink aria-label="自动完成链接阅读"></label>
        <p class="editor-hint">关闭的任务类型自动跳过并记入清单；测验由上方测验开关单独控制。</p>
      </div>
    </details>
    <details class="cx-disclosure study-more-settings">
      <summary>通知与全局设置</summary>
      <div class="cx-disclosure-body">
        <label class="cx-form-row"><span class="setting-title">需要处理时通知我</span><input type="checkbox" role="switch" class="switch" data-study-notifications aria-label="需要处理时通知我" aria-describedby="cx-study-notification-help" disabled></label>
        <p class="editor-hint" id="cx-study-notification-help" role="status" aria-live="polite">系统通知默认关闭，工具箱内的提示始终显示。</p>
        <hr class="cx-divider">
        <div class="cx-inline-links">
          <button class="button compact" type="button" data-study-answer-settings="question-bank">言溪设置</button>
          <button class="button compact" type="button" data-study-answer-settings="api">AI 设置</button>
          <button class="button compact" type="button" data-study-notification-settings>通知与功能</button>
          <a class="text-button" href="${PROJECT_HOMEPAGE_URL}" target="_blank" rel="noopener noreferrer">GitHub 首页</a>
        </div>
      </div>
    </details>
  `;

  const segmented = createSegmentedControl({
    ariaLabel: '章节学习视图切换',
    tabs: [
      { id: 'study', label: '进度 · 播放', panel: studyPanel },
      { id: 'quiz', label: '测验', panel: quizPanel },
      { id: 'settings', label: '设置', panel: settingsPanel },
    ],
    initial: 'study',
    onChange() { render(); },
  });
  segmented.setVisible('quiz', false);

  root.append(hero, sourceBanner, segmented.element, studyPanel, quizPanel, settingsPanel);

  function element<T extends HTMLElement>(selector: string): T {
    const found = root.querySelector<T>(selector);
    if (!found) throw new Error(`Missing study UI element: ${selector}`);
    return found;
  }

  const chapter = element<HTMLElement>('.study-chapter');
  const meta = element<HTMLElement>('.study-meta');
  const message = element<HTMLElement>('.study-message');
  const start = element<HTMLButtonElement>('[data-study-action="start"]');
  const enableFeatureButton = element<HTMLButtonElement>('[data-study-action="enable-feature"]');
  const stop = element<HTMLButtonElement>('[data-study-action="stop"]');
  const sourceBannerText = sourceBanner.querySelector<HTMLElement>('span')!;
  const openSettingsTab = sourceBanner.querySelector<HTMLButtonElement>('[data-study-open-settings]')!;

  const enable = element<HTMLInputElement>('.study-enable input');
  const mode = element<HTMLSelectElement>('#cx-study-start-mode');
  const advanceMode = element<HTMLSelectElement>('#cx-study-advance-mode');
  const enableMedia = element<HTMLInputElement>('[data-study-enable-media]');
  const enableCourseware = element<HTMLInputElement>('[data-study-enable-courseware]');
  const enableHyperlink = element<HTMLInputElement>('[data-study-enable-hyperlink]');
  const videoQuiz = element<HTMLSelectElement>('#cx-study-video-quiz');
  const rate = element<HTMLSelectElement>('#cx-study-rate');
  const rateWarning = element<HTMLElement>('#cx-study-rate-warning');
  const muted = element<HTMLInputElement>('[data-study-muted]');
  const autoResume = element<HTMLInputElement>('[data-study-auto-resume]');
  const chapterAnswer = element<HTMLInputElement>('[data-study-chapter-answer]');
  const quizSub = element<HTMLElement>('.study-quiz-sub');
  const chapterAnswerFinish = element<HTMLSelectElement>('#cx-study-chapter-answer-finish');
  const chapterAnswerReminder = element<HTMLElement>('#cx-study-submit-reminder');
  const skipUnknown = element<HTMLInputElement>('[data-study-skip-unknown]');
  const answerSources = element<HTMLElement>('.study-answer-source');
  const answerSource = element<HTMLSelectElement>('#cx-study-answer-source');
  const answerSourcesMessage = element<HTMLElement>('.study-source-status');
  const alertBankSettings = element<HTMLButtonElement>('[data-study-alert-settings="question-bank"]');
  const alertApiSettings = element<HTMLButtonElement>('[data-study-alert-settings="api"]');
  const alertFeatureSettings = element<HTMLButtonElement>('[data-study-alert-settings="features"]');
  const answerRecheck = element<HTMLButtonElement>('[data-study-answer-recheck]');
  const notificationToggle = element<HTMLInputElement>('[data-study-notifications]');
  const notificationHelp = element<HTMLElement>('#cx-study-notification-help');
  const feedback = element<HTMLElement>('.study-preference-feedback');
  const skipped = element<HTMLDetailsElement>('.study-skipped');
  const skippedSummary = element<HTMLElement>('.study-skipped summary');
  const skippedList = element<HTMLUListElement>('.study-skipped ul');

  for (const value of STUDY_RATES) {
    const option = document.createElement('option');
    option.value = String(value);
    option.textContent = `${value} 倍`;
    rate.append(option);
  }

  let saving = false;
  let preferencesSaving = false;
  let pendingPreferences: StudyPreferences | undefined;
  let answerState = context.questionAnswer?.getState();
  let localError = '';
  let preferenceFeedback = '';
  let disposed = false;
  let renderedSkipped = '';
  let notifications: StudyNotificationSettings | undefined;
  let notificationSaving = false;
  let notificationRevision = 0;
  let lastQuiz = false;

  function render(): void {
    if (disposed) return;
    const enabled = Boolean(settings?.enabled && settings.features['chapter-study']);
    const quiz = Boolean(answerView) && (state.taskType === 'chapter-test'
      || (!state.taskType && Boolean(answerState?.papers?.some(value => value.scene === 'chapter-test'))));

    if (quiz !== lastQuiz) {
      segmented.setVisible('quiz', quiz);
      if (quiz) segmented.select('quiz');
      else if (segmented.active() === 'quiz') segmented.select('study');
      lastQuiz = quiz;
    }

    root.dataset.task = quiz ? 'chapter-test' : state.taskType || 'waiting';
    answerView?.update(settings, saving);

    enable.checked = Boolean(settings?.features['chapter-study']);
    enable.disabled = !settings?.enabled || saving;
    const preferencesDisabled = !enabled || saving || preferencesSaving;
    const selectedPreferences = pendingPreferences || state.preferences;

    mode.value = state.preferences.startMode;
    mode.disabled = preferencesDisabled || state.running;
    mode.title = state.running ? '暂停后可更改学习起点。' : '';
    advanceMode.value = selectedPreferences.advanceMode ?? 'auto-next';
    advanceMode.disabled = preferencesDisabled;
    enableMedia.checked = selectedPreferences.enableMedia !== false;
    enableMedia.disabled = preferencesDisabled || state.running;
    enableCourseware.checked = selectedPreferences.enableCourseware !== false;
    enableCourseware.disabled = preferencesDisabled || state.running;
    enableHyperlink.checked = selectedPreferences.enableHyperlink !== false;
    enableHyperlink.disabled = preferencesDisabled || state.running;
    videoQuiz.value = selectedPreferences.videoQuiz;
    videoQuiz.disabled = preferencesDisabled;
    rate.value = String(selectedPreferences.playbackRate);
    rate.disabled = preferencesDisabled;
    rateWarning.hidden = selectedPreferences.playbackRate <= 2;
    rateWarning.textContent = rateWarning.hidden ? '' : '超过 2 倍速有播放失败风险；失败后降至 2 倍，再失败降至 1 倍。'
      + (selectedPreferences.autoResume ? '已开启自动续播。' : '自动续播已关闭，需手动播放。');
    if (rateWarning.hidden) rate.removeAttribute('aria-describedby');
    else rate.setAttribute('aria-describedby', rateWarning.id);
    muted.checked = state.preferences.muted;
    muted.disabled = preferencesDisabled;
    autoResume.checked = selectedPreferences.autoResume;
    autoResume.disabled = preferencesDisabled;

    chapterAnswer.checked = selectedPreferences.chapterAnswer ?? true;
    chapterAnswer.disabled = preferencesDisabled || state.running;
    chapterAnswer.title = state.running ? '暂停后可更改章节测验联动。' : '';
    quizSub.hidden = !chapterAnswer.checked;
    chapterAnswerFinish.value = selectedPreferences.chapterAnswerFinish ?? 'save';
    chapterAnswerFinish.disabled = preferencesDisabled || state.running || !chapterAnswer.checked;
    chapterAnswerFinish.title = state.running ? '暂停后可更改章节测验完成方式。' : '';
    chapterAnswerReminder.hidden = !enabled || !chapterAnswer.checked || chapterAnswerFinish.value !== 'submit';
    skipUnknown.checked = selectedPreferences.chapterAnswerSkipUnknown !== false;
    skipUnknown.disabled = chapterAnswerFinish.disabled;
    chapterAnswerReminder.textContent = skipUnknown.checked
      ? '全卷答齐后提交。有题跳过时暂存草稿，继续后续任务。'
      : '按当前来源尽力补答，全卷答齐后提交。';

    const answerVideoQuiz = selectedPreferences.videoQuiz === 'answer';
    const needsAnswerSource = enabled && (chapterAnswer.checked || answerVideoQuiz) && Boolean(answerState);
    let sourcesReady = true;
    let sourceWarningMessage = '';
    if (answerState && settings && needsAnswerSource) {
      answerSource.value = answerState.source ?? '';
      answerSource.disabled = !enabled || saving || answerState.running || Boolean(answerState.sourceSaving);
      const answerEnabled = isFeatureEnabled(settings, 'question-answer');
      const chapterSource = answerSourceNotice(answerState);
      const videoSource = answerState.sources && planAnswerSource('ai', answerState.sources);
      const chapterReady = answerEnabled && Boolean(chapterSource.first);
      const videoReady = answerEnabled && Boolean(videoSource?.first);
      sourcesReady = (!chapterAnswer.checked || chapterReady) && (!answerVideoQuiz || videoReady);
      const messages: string[] = [];
      if (!answerEnabled) messages.push('批量答题功能已关闭，请在功能设置中开启。');
      if (chapterAnswer.checked) {
        if (answerEnabled) messages.push(chapterSource.message);
        if (!chapterReady) messages.push('遇到未完成的章节测验时将暂停。');
      }
      if (answerVideoQuiz) {
        if (answerEnabled && !videoReady) messages.push(videoSource?.message ?? answerState.sourcesError ?? '正在检查 AI 配置…');
        if (!videoReady) messages.push('视频内题目将随机答题。');
      }
      sourceWarningMessage = messages.join(' ');
      answerSourcesMessage.textContent = sourceWarningMessage;
      answerSourcesMessage.dataset.kind = sourcesReady ? 'success' : 'warning';
      alertBankSettings.hidden = !chapterAnswer.checked || answerState.source === 'ai';
      alertApiSettings.hidden = answerState.source === 'bank' && !answerVideoQuiz;
      alertFeatureSettings.hidden = answerEnabled;
      answerRecheck.hidden = !answerState.sourcesError;
      answerRecheck.disabled = answerState.running;
    }
    answerSources.hidden = !needsAnswerSource || (sourcesReady && !answerState?.sourcesError);

    sourceBannerText.textContent = sourceWarningMessage;
    sourceBanner.hidden = !needsAnswerSource || sourcesReady || segmented.active() === 'settings';

    notificationToggle.checked = notifications?.enabled ?? false;
    notificationToggle.disabled = !notifications || notificationSaving;
    feedback.textContent = preferencesSaving ? '正在保存学习设置…' : preferenceFeedback;
    feedback.hidden = !feedback.textContent;

    const rawMessage = localError || (!settings || !settings.enabled ? ''
      : !enabled ? '章节学习功能已关闭，点击右侧「启用学习」开启。' : state.message);
    const showMessage = Boolean(localError || (!enabled && settings?.enabled) || shouldShowStudyBanner(state.phase, state.message));
    message.textContent = rawMessage;
    message.dataset.kind = localError || state.phase === 'error' ? 'error'
      : state.phase === 'verification' || state.phase === 'manual-play' || state.phase === 'draft-review' || state.phase === 'video-quiz' || state.phase === 'paused' ? 'warning'
        : state.phase === 'complete' && !state.skipped.length ? 'success' : 'info';
    message.hidden = !rawMessage || !showMessage || (quiz && !localError && enabled && state.phase === 'running' && Boolean(answerState?.running));

    const chapterTitle = state.chapterTitle || '等待识别当前章节';
    chapter.textContent = chapterTitle;
    chapter.title = chapterTitle;
    const metaParts: string[] = [];
    if (state.taskType) metaParts.push(taskLabels[state.taskType]);
    if (state.taskType === 'video' && state.running) metaParts.push(`${selectedPreferences.playbackRate} 倍速`);
    metaParts.push(`完成 ${state.completed}`);
    if (state.skipped.length) metaParts.push(`跳过 ${state.skipped.length}`);
    meta.textContent = metaParts.join(' · ');

    const canContinue = state.phase === 'draft-review' || state.phase === 'paused';
    const featureDisabledOnly = Boolean(settings?.enabled && !settings.features['chapter-study']);
    enableFeatureButton.hidden = !featureDisabledOnly;
    enableFeatureButton.disabled = saving;
    start.hidden = featureDisabledOnly || state.running || Boolean(answerState?.running) || (quiz && manualAnswerOnly() && !canContinue);
    start.disabled = !enabled || saving || preferencesSaving || state.phase === 'unsupported';
    start.textContent = canContinue ? '继续学习' : state.phase === 'complete' ? '重新开始' : '开始学习';
    stop.hidden = state.phase !== 'draft-review' && !state.running && !answerState?.running;
    stop.disabled = false;

    const quizCount = answerState?.rows.length ?? 0;
    segmented.setCount('quiz', quizCount ? String(quizCount) : '');
    segmented.setDot('settings', !sourcesReady ? 'warning' : '');
    segmented.setDot('study', state.skipped.length ? 'warning' : '');

    skipped.hidden = state.skipped.length === 0;
    skippedSummary.textContent = `已跳过 ${state.skipped.length} 项 · 查看原因`;
    const skippedSignature = JSON.stringify(state.skipped);
    if (skippedSignature !== renderedSkipped) {
      renderedSkipped = skippedSignature;
      skippedList.replaceChildren(...state.skipped.map((reason) => {
        const item = document.createElement('li');
        item.textContent = reason;
        return item;
      }));
    }

    context.setShellStatus?.({
      badge: phaseLabels[state.phase],
      tone: phaseTone(state.phase, enabled),
      detail: !enabled ? '自动学习已关闭'
        : !sourcesReady ? '测验来源待配置'
          : state.taskType ? taskLabels[state.taskType] : `${selectedPreferences.playbackRate} 倍速`,
      running: state.running || Boolean(answerState?.running),
    });
  }

  async function savePreferences(update: Partial<StudyPreferences>): Promise<void> {
    if (preferencesSaving || disposed) return;
    const next = { ...state.preferences, ...update };
    preferencesSaving = true;
    pendingPreferences = next;
    preferenceFeedback = '';
    localError = '';
    render();
    try {
      await study.updatePreferences(next);
      preferenceFeedback = '学习设置已保存。';
    } catch {
      localError = '学习设置保存失败，已恢复原设置，请重试。';
    } finally {
      preferencesSaving = false;
      pendingPreferences = undefined;
      render();
    }
  }

  function setChapterStudyEnabled(nextEnabled: boolean): void {
    localError = '';
    void context.saveSettings((current) => ({ ...current, features: { ...current.features, 'chapter-study': nextEnabled } }))
      .catch(() => { localError = '章节学习开关保存失败，请重试。'; render(); });
  }

  openSettingsTab.addEventListener('click', () => { segmented.select('settings', true); render(); }, { signal });
  enableFeatureButton.addEventListener('click', () => setChapterStudyEnabled(true), { signal });
  enable.addEventListener('change', () => setChapterStudyEnabled(enable.checked), { signal });
  mode.addEventListener('change', () => { void savePreferences({ startMode: mode.value === 'current-forward' ? 'current-forward' : 'first-unfinished' }); }, { signal });
  advanceMode.addEventListener('change', () => { void savePreferences({ advanceMode: advanceMode.value === 'pause-after-chapter' ? 'pause-after-chapter' : 'auto-next' }); }, { signal });
  enableMedia.addEventListener('change', () => { void savePreferences({ enableMedia: enableMedia.checked }); }, { signal });
  enableCourseware.addEventListener('change', () => { void savePreferences({ enableCourseware: enableCourseware.checked }); }, { signal });
  enableHyperlink.addEventListener('change', () => { void savePreferences({ enableHyperlink: enableHyperlink.checked }); }, { signal });
  videoQuiz.addEventListener('change', () => {
    const value = videoQuiz.value;
    if (value === 'answer' || value === 'ignore' || value === 'random') void savePreferences({ videoQuiz: value });
  }, { signal });
  rate.addEventListener('change', () => { void savePreferences({ playbackRate: Number(rate.value) }); }, { signal });
  muted.addEventListener('change', () => { void savePreferences({ muted: muted.checked }); }, { signal });
  autoResume.addEventListener('change', () => { void savePreferences({ autoResume: autoResume.checked }); }, { signal });
  chapterAnswer.addEventListener('change', () => { void savePreferences({ chapterAnswer: chapterAnswer.checked }); }, { signal });
  skipUnknown.addEventListener('change', () => { void savePreferences({ chapterAnswerSkipUnknown: skipUnknown.checked }); }, { signal });
  chapterAnswerFinish.addEventListener('change', () => {
    const value = chapterAnswerFinish.value;
    void savePreferences({ chapterAnswerFinish: value === 'submit' || value === 'stay' ? value : 'save' });
  }, { signal });
  for (const btn of root.querySelectorAll<HTMLButtonElement>('[data-study-answer-settings]')) {
    btn.addEventListener('click', () => {
      void context.openSettings(btn.dataset.studyAnswerSettings as SettingsSection).catch(() => {
        if (!disposed) { localError = '无法打开设置，请从扩展菜单进入设置页。'; render(); }
      });
    }, { signal });
  }
  answerRecheck.addEventListener('click', () => context.questionAnswer?.refreshSources(), { signal });
  answerSource.addEventListener('change', () => {
    if (answerSource.disabled) return;
    const value = answerSource.value;
    if (value === 'ai' || value === 'bank' || value === 'prefer-bank') context.questionAnswer?.setSource(value);
  }, { signal });
  const openNotificationSettings = () => {
    void context.openSettings('features').catch(() => {
      if (!disposed) notificationHelp.textContent = '无法打开设置页，请从扩展菜单进入“功能设置”。';
    });
  };
  element<HTMLButtonElement>('[data-study-notification-settings]').addEventListener('click', openNotificationSettings, { signal });
  notificationToggle.addEventListener('change', () => {
    if (!notifications || notificationSaving) return;
    const enabled = notificationToggle.checked;
    if (enabled && !notifications.granted) {
      notificationHelp.textContent = '请在扩展设置页点击“开启系统通知”完成首次授权，授权后自动启用。';
      render();
      openNotificationSettings();
      return;
    }
    notificationSaving = true;
    render();
    void writeNotificationSettings(enabled).then(value => {
      notifications = value;
      if (!disposed) notificationHelp.textContent = enabled ? '系统通知已开启，同一次验证只提醒一次。' : '系统通知已关闭，工具箱内仍显示提示。';
    }).catch(() => { if (!disposed) notificationHelp.textContent = '通知设置保存失败，请重试。'; })
      .finally(() => { notificationSaving = false; render(); });
  }, { signal });

  const unsubscribeNotifications = subscribeNotificationSettings(value => {
    notificationRevision++;
    notifications = value;
    if (!disposed) notificationHelp.textContent = value.enabled ? '系统通知已开启，同一次验证只提醒一次。' : '系统通知已关闭，工具箱内仍显示提示。';
    render();
  });
  const initialNotificationRevision = notificationRevision;
  void readNotificationSettings().then(value => {
    if (notificationRevision === initialNotificationRevision) notifications = value;
    render();
  }).catch(() => { if (!disposed) notificationHelp.textContent = '通知设置读取失败，请打开“通知设置”重试。'; });

  start.addEventListener('click', () => { localError = ''; study.start(); }, { signal });
  stop.addEventListener('click', () => { localError = ''; study.stop(); context.questionAnswer?.stop(); }, { signal });

  const unsubscribe = study.subscribe((value) => {
    const enteringQuiz = value.taskType === 'chapter-test' && (state.taskType !== 'chapter-test' || state.chapterTitle !== value.chapterTitle
      || (value.phase === 'draft-review' && state.phase !== 'draft-review'));
    state = value; render();
    if (enteringQuiz && root.isConnected && !root.closest('[hidden]')) answerView?.refresh?.();
  });

  let draftPreviewTimer: ReturnType<typeof setTimeout> | undefined;
  const unsubscribeAnswer = context.questionAnswer?.subscribe(value => {
    const invalidated = value.previewStale && (!answerState?.previewStale || value.message !== answerState.message);
    answerState = value; render();
    if (invalidated && !value.previewing && !value.running && state.phase === 'draft-review') {
      clearTimeout(draftPreviewTimer);
      draftPreviewTimer = setTimeout(() => {
        if (state.phase === 'draft-review' && root.isConnected && !root.closest('[hidden]') && !answerState?.running) context.questionAnswer?.preview?.();
      }, 150);
    }
  });

  render();
  return {
    element: root,
    update(value: Settings | undefined, pending: boolean) { settings = value; saving = pending; render(); },
    refresh() { state = study.getState(); answerView?.refresh?.(); render(); },
    activateSection(section) {
      if (section === 'study' || section === 'quiz' || section === 'settings') {
        segmented.select(section);
        render();
      }
    },
    dispose() {
      disposed = true;
      clearTimeout(draftPreviewTimer);
      unsubscribe();
      unsubscribeAnswer?.();
      unsubscribeNotifications();
      segmented.dispose();
      answerView?.dispose();
      listeners.abort();
      root.remove();
    },
  };
}
