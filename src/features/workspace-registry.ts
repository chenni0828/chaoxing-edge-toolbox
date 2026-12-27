import { createAiAnswerView } from './ai-answer/ui';
import { aiAnswerStyles } from './ai-answer/ui/styles';
import { isThinkLadderUrl } from './ai-answer/adapters/think-ladder';
import type { AiAnswerController } from './ai-answer/types';
import type { ApiStatus } from './api-settings/types';
import { createChapterStudyView } from './chapter-study/ui';
import { chapterStudyStyles } from './chapter-study/styles';
import { isChapterStudyUrl } from './chapter-study/adapters/chapter';
import type { StudyController } from './chapter-study/types';
import { createPageToolsView } from './page-tools/ui';
import { createAllowPasteView } from './allow-paste/ui';
import { createQuestionExtractView } from './question-extract/ui';
import { questionExtractStyles } from './question-extract/ui/styles';
import type { ExtractionResponse } from '../shared/messages';
import type { Settings } from './toolbox-settings/types';
import type { SettingsSection } from '../platform/settings-navigation';
import type { ToolboxView } from './floating-toolbox/preferences';
import { createSegmentedControl } from './floating-toolbox/segmented';
import { pageToolsTitle, pageContextFromUrl, type PageContext } from '../platform/page-context';
import { getPlatform, type PlatformId } from '../shared/sites';
import { createZjoocStudyView } from './zjooc-study/ui';
import { zjoocStudyStyles } from './zjooc-study/styles';
import type { ZjoocStudyController } from './zjooc-study/types';
import type { QuestionAnswerController } from './question-answer/types';
import { createQuestionAnswerView } from './question-answer/ui';
import { questionAnswerStyles } from './question-answer/styles';
import { createPageBankExchangeView } from './answer-exchange/ui';
import { answerExchangeStyles } from './answer-exchange/styles';
import { quickLookupStyles } from './quick-lookup/styles';

export type ShellStatusTone = 'neutral' | 'active' | 'warning' | 'error';

export interface ShellStatus {
  badge?: string;
  tone?: ShellStatusTone;
  detail?: string;
  running?: boolean;
}

export interface WorkspaceView {
  element: HTMLElement;
  update(settings: Settings | undefined, saving: boolean): void;
  refresh?(): void;
  updatePage?(context: PageContext): void;
  activateSection?(section: string): void;
  dispose(): void;
}

export interface WorkspaceContext {
  getSettings(): Settings | undefined;
  saveSettings(update: (current: Settings) => Settings): Promise<void>;
  extract(): Promise<ExtractionResponse>;
  openSettings(section?: SettingsSection): Promise<void>;
  getApiStatus(): Promise<ApiStatus>;
  setShellStatus?(status: ShellStatus | undefined): void;
  ai?: AiAnswerController;
  questionAnswer?: QuestionAnswerController;
  study?: StudyController;
  zjoocStudy?: ZjoocStudyController;
}

/** Register feature workspaces here; the floating shell only reads descriptors. */
export const WORKSPACES: ReadonlyArray<{
  id: ToolboxView;
  platform: PlatformId;
  title: string;
  titleOnPage?(context: PageContext): string;
  icon: 'extract' | 'ai' | 'study';
  defaultOnPage?(url: string): boolean;
  visibleOnPage?(context: PageContext): boolean;
  create(context: WorkspaceContext, scene: PageContext): WorkspaceView;
}> = [
  { id: 'page-tools', platform: 'chaoxing', title: '页面工具', titleOnPage: pageToolsTitle, icon: 'extract', visibleOnPage: scene => scene !== 'chapter' && scene !== 'think-ladder', create: createPageToolsView },
  { id: 'answer', platform: 'chaoxing', title: '思维阶梯', icon: 'ai', visibleOnPage: scene => scene === 'think-ladder', defaultOnPage: isThinkLadderUrl, create(context) {
    if (!context.ai) throw new Error('Missing Chaoxing answer controller');
    const answerView = createAiAnswerView({ ...context, ai: context.ai, supported: isThinkLadderUrl(location.href) });
    const pasteView = createAllowPasteView(context);
    const extractView = createQuestionExtractView(context);
    const answerPanel = document.createElement('div');
    answerPanel.className = 'cx-tab-panel';
    answerPanel.append(answerView.element);
    const extractPanel = document.createElement('div');
    extractPanel.className = 'cx-tab-panel';
    extractPanel.append(pasteView.element, extractView.element);
    const segmented = createSegmentedControl({
      ariaLabel: '思维阶梯功能切换',
      tabs: [
        { id: 'ai', label: 'AI 作答', panel: answerPanel },
        { id: 'extract', label: '题目提取', panel: extractPanel },
      ],
      initial: 'ai',
    });
    const element = document.createElement('section');
    element.className = 'feature-view';
    element.setAttribute('aria-label', '思维阶梯');
    element.append(segmented.element, answerPanel, extractPanel);
    return {
      element,
      update(settings, saving) { answerView.update(settings, saving); pasteView.update(settings, saving); extractView.update(settings, saving); },
      refresh: answerView.refreshApiStatus,
      activateSection(section) { if (section === 'extract') segmented.select('extract'); else if (section === 'ai') segmented.select('ai'); },
      dispose() { segmented.dispose(); answerView.dispose(); pasteView.dispose(); extractView.dispose(); element.remove(); },
    };
  } },
  { id: 'chapter-study', platform: 'chaoxing', title: '章节学习', icon: 'study', visibleOnPage: scene => scene === 'chapter', defaultOnPage: isChapterStudyUrl, create(context) {
    if (!context.study) throw new Error('Missing Chaoxing study controller');
    return createChapterStudyView({ ...context, study: context.study });
  } },
  { id: 'page-tools', platform: 'zjooc', title: '阶段测试', titleOnPage: pageToolsTitle, icon: 'ai',
    visibleOnPage: scene => scene === 'zjooc-test' || scene === 'zjooc-review', create(context, scene) {
    if (scene === 'zjooc-review') return createPageBankExchangeView({ setShellStatus: context.setShellStatus });
    if (!context.questionAnswer) throw new Error('Missing Zjooc answer controller');
    return createQuestionAnswerView({
      answer: context.questionAnswer,
      openSettings: context.openSettings,
      setShellStatus: context.setShellStatus,
      title: '阶段测试',
      scene: 'zjooc-test',
    });
  } },
  { id: 'zjooc-study', platform: 'zjooc', title: '章节学习', icon: 'study', visibleOnPage: scene => scene === 'generic', create: createZjoocStudyView },
];

export function getWorkspaces(platformId?: PlatformId, context?: PageContext): typeof WORKSPACES {
  return WORKSPACES.filter(workspace => workspace.platform === platformId && (context === undefined || !workspace.visibleOnPage || workspace.visibleOnPage(context)));
}

export function getDefaultWorkspace(url: string): ToolboxView {
  const workspaces = getWorkspaces(getPlatform(url)?.id, pageContextFromUrl(url));
  return workspaces.find((workspace) => workspace.defaultOnPage?.(url))?.id ?? workspaces[0]?.id ?? 'page-tools';
}

/** Older open-panel requests still open the current scene instead of an unrelated tab. */
export function resolveSceneWorkspace(platformId: PlatformId, context: PageContext, requested?: ToolboxView): ToolboxView {
  const visible = getWorkspaces(platformId, context);
  return visible.find(workspace => workspace.id === requested)?.id ?? visible[0]?.id ?? 'page-tools';
}

export const workspaceStyles = [questionExtractStyles, aiAnswerStyles, questionAnswerStyles, answerExchangeStyles, chapterStudyStyles, zjoocStudyStyles, quickLookupStyles].join('\n');
