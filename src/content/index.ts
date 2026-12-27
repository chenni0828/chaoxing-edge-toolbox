// Licensed under GPLv3. See NOTICE for the Section 7(b) attribution terms.
import { requestExtension } from '../core/extension-rpc';
import { createAiAnswerController } from '../features/ai-answer/controller';
import { generateAnswer } from '../features/ai-answer/client';
import { createEditorClient } from '../features/ai-answer/editor-client';
import type { AiAnswerController } from '../features/ai-answer/types';
import { getApiStatus, subscribeApiStatus } from '../features/api-settings/client';
import { installFloatingPanel, type FloatingPanelController } from '../features/floating-toolbox';
import { readUiPreferences, writeUiPreferences, subscribeUiPreferences } from '../features/floating-toolbox/client';
import { normalizeToolboxView } from '../features/floating-toolbox/preferences';
import { installQuestionExtraction } from '../features/question-extract/content';
import { openSettings } from '../platform/settings-navigation';
import { readSettings, subscribeSettings, writeSettings } from '../platform/storage';
import { bridgeMessage, connectIsolatedBridge } from '../shared/bridge';
import { COLLECT_QUESTIONS, OPEN_PANEL, type ExtractionResponse, type PageStatus } from '../shared/messages';
import { defaultSettings, isFeatureEnabled, type Settings } from '../shared/settings';
import { createStudyFrameClient } from '../features/chapter-study/client';
import { createStudyController } from '../features/chapter-study/controller';
import { createVideoQuizResolver } from '../features/chapter-study/video-quiz-answer';
import type { StudyController } from '../features/chapter-study/types';
import { getDocumentPlatform } from '../shared/sites';
import { isFeatureSupported } from '../features/catalog';
import { createZjoocStudyController } from '../features/zjooc-study/controller';
import { createZjoocStudyClient } from '../features/zjooc-study/client';
import type { ZjoocStudyController } from '../features/zjooc-study/types';
import {
  armAutoNextRun, clearAutoNextRun, clearSessionCache, createQuestionAnswerClient, generateQuestionAnswer, getAnswerSourcesStatus,
  peekAutoNextRun, reviewQuestionAnswers, saveAnswerSource, setAutoNextQuestion, setBlankAutoSave, setSessionCache, subscribeAnswerSource,
} from '../features/question-answer/client';
import { createQuestionAnswerController, type ChapterAnswerController } from '../features/question-answer/controller';
import { canPreviewQuestions } from '../features/question-answer/permissions';
import { createZjoocAnswerRuntime } from '../features/question-answer/zjooc-client';
import { subscribeQuestionBankStatus } from '../features/question-bank/client';
import { readAnswerPacing, subscribeAnswerPacing } from '../features/answer-pacing/client';
import { createFillPacer } from '../features/answer-pacing/scheduler';

function install(): void {
  const identified = getDocumentPlatform(window);
  if (!identified || (identified.id === 'zjooc' && window !== window.top)) return;
  const platform = identified;
  let settings = { ...defaultSettings(), enabled: false };
  let loaded = false;
  let revision = 0;
  let storageEvents = 0;
  let status: PageStatus = { ready: false, enabled: false, activeFeatures: [], errors: [] };
  let floatingPanel: FloatingPanelController | undefined;
  let ai: AiAnswerController | undefined;
  let questionAnswer: ChapterAnswerController | undefined;
  let study: StudyController | undefined;
  let zjoocStudy: ZjoocStudyController | undefined;
  const answerEnabled = () => loaded && isFeatureEnabled(settings, 'question-answer');

  function apply(next: Settings): void {
    const aiChanged = settings.enabled !== next.enabled || settings.features['ai-answer'] !== next.features['ai-answer'];
    const answerChanged = aiChanged || settings.features['question-answer'] !== next.features['question-answer'];
    settings = next;
    loaded = true;
    revision += 1;
    status = { ready: platform.id === 'zjooc', enabled: settings.enabled,
      activeFeatures: platform.id === 'zjooc' ? (['zjooc-study', 'question-answer'] as const).filter(id => isFeatureEnabled(settings, id)) : [], errors: [] };
    bridge?.send(bridgeMessage({ kind: 'apply', revision, settings }));
    if (aiChanged) ai?.settingsChanged();
    if (answerChanged) { questionAnswer?.settingsChanged(); study?.answerSettingsChanged(); }
    answerClient?.settingsChanged();
    studyClient?.settingsChanged();
    study?.settingsChanged();
    zjoocStudy?.settingsChanged();
    floatingPanel?.update(settings);
  }

  const bridge = platform.id === 'chaoxing' ? connectIsolatedBridge(window, (message) => {
    studyClient?.receive(message);
    answerClient?.receive(message);
    if (message.kind === 'editor-result') editorClient?.receive(message);
    else if (message.kind === 'ready' && loaded) bridge?.send(bridgeMessage({ kind: 'apply', revision, settings }));
    else if (message.kind === 'applied' && message.revision === revision && loaded) {
      const active = message.activeFeatures.filter(id => isFeatureSupported(id, platform.id));
      if (isFeatureEnabled(settings, 'question-extract')) active.push('question-extract');
      if (isFeatureEnabled(settings, 'ai-answer')) active.push('ai-answer');
      if (isFeatureEnabled(settings, 'question-answer')) active.push('question-answer');
      status = { ready: true, enabled: settings.enabled, activeFeatures: active, errors: message.errors };
    }
  }) : undefined;
  const editorClient = bridge ? createEditorClient(bridge) : undefined;
  const studyClient = bridge ? createStudyFrameClient(bridge, () => loaded ? settings : undefined) : undefined;
  const answerClient = bridge ? createQuestionAnswerClient(bridge, () => loaded ? settings : undefined, window) : undefined;
  const answerRuntime = answerClient?.runtime ?? (platform.id === 'zjooc' ? createZjoocAnswerRuntime(window, answerEnabled) : undefined);
  subscribeSettings((next) => { storageEvents += 1; apply(next); });
  const startEvents = storageEvents;
  const initialSettings = readSettings().then((next) => {
    if (storageEvents === startEvents) apply(next);
  }).catch(() => { status.errors = ['无法读取设置，请重新加载扩展并刷新页面。']; });
  if (platform.id === 'chaoxing') installQuestionExtraction(() => loaded ? settings : undefined, initialSettings);

  if (window === window.top) {
    const waitBeforeFill = createFillPacer({ minimum: async () => (await readAnswerPacing()).minimumQuestionMs });
    if (answerRuntime) {
      questionAnswer = createQuestionAnswerController({
        runtime: answerRuntime,
        isEnabled: answerEnabled,
        canPreview: () => platform.id === 'zjooc' ? answerEnabled() : loaded && canPreviewQuestions(settings),
        getSources: getAnswerSourcesStatus,
        saveSource: saveAnswerSource,
        setBlankAutoSave,
        setAutoNextQuestion: platform.id === 'chaoxing' ? setAutoNextQuestion : undefined,
        setSessionCache,
        clearSessionCache,
        autoNextRun: platform.id === 'chaoxing' ? { arm: armAutoNextRun, peek: peekAutoNextRun, clear: clearAutoNextRun } : undefined,
        generate: generateQuestionAnswer,
        review: reviewQuestionAnswers,
        waitBeforeFill,
      });
      if (platform.id === 'chaoxing' && /\/(?:mooc2\/)?(?:exam|work)(?:\/|$)/i.test(window.location.pathname)) {
        const answer = questionAnswer;
        void initialSettings.then(() => {
          if (loaded && canPreviewQuestions(settings)) answer.preview?.();
        });
        window.addEventListener('pageshow', (event) => {
          if (event.persisted && loaded && canPreviewQuestions(settings)) answer.preview?.();
        });
      }
    }
    if (platform.id === 'chaoxing' && studyClient && editorClient && questionAnswer) {
      const answer = questionAnswer;
      study = createStudyController({ document, isEnabled: () => loaded && isFeatureEnabled(settings, 'chapter-study'), runtime: studyClient.runtime,
        resolveVideoQuiz: createVideoQuizResolver(() => answerEnabled() && isFeatureEnabled(settings, 'ai-answer'), waitBeforeFill),
        chapterTestHandler: async (target, context) => {
          if (context.preferences.chapterAnswer === false) return { status: 'skipped', message: '章节测验自动答题已关闭，需手动完成。' };
          return answer.runChapter(target, context.signal, context.preferences.chapterAnswerFinish ?? 'save', context.discoveryDeadline,
            context.findReloadedQuiz, context.preferences.chapterAnswerSkipUnknown !== false);
        },
      });
      ai = createAiAnswerController({
        document,
        isEnabled: () => loaded && isFeatureEnabled(settings, 'ai-answer'),
        apiConfigured: async () => { const value = await getApiStatus(); return value.configured && value.authorized; },
        readAnswer: editorClient.readAnswer,
        writeAnswer: editorClient.writeAnswer,
        generate: generateAnswer,
        waitBeforeFill,
      });
    } else if (platform.id === 'zjooc') {
      zjoocStudy = createZjoocStudyController({ document, isEnabled: () => loaded && isFeatureEnabled(settings, 'zjooc-study'), runtime: createZjoocStudyClient() });
    }
    floatingPanel = installFloatingPanel({
      platform,
      getSettings: () => loaded ? settings : undefined,
      saveSettings: async (update) => {
        const current = await readSettings();
        const next = update(current);
        await writeSettings(next);
        const stored = await readSettings();
        if (JSON.stringify(settings) !== JSON.stringify(stored)) apply(stored);
      },
      extract: async () => {
        await initialSettings;
        if (platform.id !== 'chaoxing' || !loaded || !isFeatureEnabled(settings, 'question-extract')) return { ok: false, error: '请在学习通开启工具箱和题目提取功能。' };
        return requestExtension<ExtractionResponse>(COLLECT_QUESTIONS);
      },
      openSettings,
      getApiStatus,
      ai,
      questionAnswer,
      study,
      zjoocStudy,
      loadUiPreferences: readUiPreferences,
      saveUiPreferences: writeUiPreferences,
      version: chrome.runtime.getManifest().version,
    });
    if (questionAnswer) {
      const answerSettingsChanged = () => { questionAnswer?.settingsChanged(); floatingPanel?.update(settings); };
      const aiSettingsChanged = () => { ai?.settingsChanged(); study?.answerSettingsChanged(); answerSettingsChanged(); };
      subscribeApiStatus(aiSettingsChanged);
      subscribeQuestionBankStatus(answerSettingsChanged);
      subscribeAnswerSource(answerSettingsChanged, () => questionAnswer?.refreshSources());
      subscribeAnswerPacing(aiSettingsChanged);
    }
    subscribeUiPreferences((preferences) => floatingPanel?.updatePreferences?.(preferences));
  }

  window.addEventListener('pagehide', () => { if (questionAnswer) questionAnswer.stop({ preserveAutoNext: true }); else answerRuntime?.cancel(); });

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id) return;
    if (message?.type === 'toolbox:get-status') sendResponse(status);
    else if (message?.type === OPEN_PANEL && floatingPanel) {
      floatingPanel.open(normalizeToolboxView(message.view));
      sendResponse({ ok: true });
    }
  });
}

install();
