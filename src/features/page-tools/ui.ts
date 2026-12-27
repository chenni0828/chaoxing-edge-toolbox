import { pageToolsTitle, readPageContext, type PageContext } from '../../platform/page-context';
import { createSegmentedControl } from '../floating-toolbox/segmented';
import { createQuestionExtractView } from '../question-extract/ui';
import { createQuickLookupView } from '../quick-lookup/ui';
import type { Settings } from '../toolbox-settings/types';
import type { WorkspaceContext, WorkspaceView } from '../workspace-registry';
import { createQuestionAnswerView } from '../question-answer/ui';

/** A scene workspace composes feature views without owning their behavior or drafts. */
export function createPageToolsView(dependencies: WorkspaceContext): WorkspaceView {
  const root = document.createElement('section');
  root.className = 'page-tools-workspace';
  const scene = readPageContext(document);
  if (dependencies.questionAnswer && (scene === 'homework' || scene === 'exam')) {
    const answer = createQuestionAnswerView({
      answer: dependencies.questionAnswer,
      openSettings: dependencies.openSettings,
      setShellStatus: dependencies.setShellStatus,
      title: pageToolsTitle(scene),
      scene,
    });
    root.append(answer.element);
    return {
      element: root,
      update(settings: Settings | undefined, saving: boolean): void { answer.update(settings, saving); },
      updatePage(context: PageContext): void { root.setAttribute('aria-label', `${pageToolsTitle(context)}辅助工具`); },
      refresh(): void { answer.refresh?.(); },
      activateSection(section: string): void { answer.activateSection?.(section); },
      dispose(): void { answer.dispose(); root.remove(); },
    };
  }

  if (scene === 'chaoxing-home') {
    const guide = document.createElement('p');
    guide.className = 'cx-banner';
    guide.dataset.kind = 'info';
    guide.textContent = '当前为学习通首页。进入课程章节、作业、考试或思维阶梯后会自动切换对应功能；下方可直接快速查题。';
    const lookup = createQuickLookupView({ openSettings: dependencies.openSettings });
    root.append(guide, lookup.element);
    const updateStatus = (settings: Settings | undefined) => {
      if (!settings?.enabled) return;
      dependencies.setShellStatus?.({ badge: '首页就绪', tone: 'neutral', detail: '快速查题可用', running: false });
    };
    return {
      element: root,
      update(settings: Settings | undefined, saving: boolean): void {
        lookup.update(settings, saving);
        updateStatus(settings);
      },
      updatePage(context: PageContext): void { root.setAttribute('aria-label', `${pageToolsTitle(context)}辅助工具`); },
      dispose(): void { lookup.dispose(); root.remove(); },
    };
  }

  const extraction = createQuestionExtractView(dependencies);
  const lookup = createQuickLookupView({ openSettings: dependencies.openSettings });
  const extractPanel = document.createElement('div');
  extractPanel.className = 'cx-tab-panel';
  extractPanel.append(extraction.element);
  const lookupPanel = document.createElement('div');
  lookupPanel.className = 'cx-tab-panel';
  lookupPanel.append(lookup.element);
  const segmented = createSegmentedControl({
    ariaLabel: '页面工具切换',
    tabs: [
      { id: 'extract', label: '题目提取', panel: extractPanel },
      { id: 'lookup', label: '快速查题', panel: lookupPanel },
    ],
    initial: 'extract',
  });
  root.append(segmented.element, extractPanel, lookupPanel);
  return {
    element: root,
    update(settings: Settings | undefined, saving: boolean): void {
      extraction.update(settings, saving);
      lookup.update(settings, saving);
    },
    updatePage(context: PageContext): void { root.setAttribute('aria-label', `${pageToolsTitle(context)}辅助工具`); },
    activateSection(section: string): void {
      if (section === 'lookup') segmented.select('lookup');
      else if (section === 'extract') segmented.select('extract');
    },
    dispose(): void { segmented.dispose(); extraction.dispose(); lookup.dispose(); root.remove(); },
  };
}
