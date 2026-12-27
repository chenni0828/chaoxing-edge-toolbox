import { pageToolsTitle, readPageContext, type PageContext } from '../../platform/page-context';
import { createAllowPasteView } from '../allow-paste/ui';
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
    const paste = createAllowPasteView(dependencies, { inline: true });
    const answer = createQuestionAnswerView({
      answer: dependencies.questionAnswer,
      openSettings: dependencies.openSettings,
      setShellStatus: dependencies.setShellStatus,
      title: pageToolsTitle(scene),
      scene,
      allowPasteView: paste,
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

  const paste = createAllowPasteView(dependencies);
  const extraction = createQuestionExtractView(dependencies);
  const lookup = createQuickLookupView({ openSettings: dependencies.openSettings });
  const extractPanel = document.createElement('div');
  extractPanel.className = 'cx-tab-panel';
  extractPanel.append(paste.element, extraction.element);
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
      paste.update(settings, saving);
      extraction.update(settings, saving);
      lookup.update(settings, saving);
    },
    updatePage(context: PageContext): void { root.setAttribute('aria-label', `${pageToolsTitle(context)}辅助工具`); },
    activateSection(section: string): void {
      if (section === 'lookup') segmented.select('lookup');
      else if (section === 'extract') segmented.select('extract');
    },
    dispose(): void { segmented.dispose(); paste.dispose(); extraction.dispose(); lookup.dispose(); root.remove(); },
  };
}
