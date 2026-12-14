import { broadcastPublic, privateStorageReady, senderPlatform, type BackgroundRoutes } from '../../core/background-context';
import { readApiStatus } from '../api-settings/background';
import { readQuestionBankStatus } from '../question-bank/background';
import { readStoredSettings } from '../toolbox-settings/background';
import { isFeatureEnabled } from '../toolbox-settings/types';
import { ANSWER_PREFERENCES_KEY, type AnswerSourceMode, type AnswerSourcesStatus } from './types';

const isSource = (value: unknown): value is AnswerSourceMode => value === 'ai' || value === 'bank' || value === 'prefer-bank';

interface AnswerPreferences { source: AnswerSourceMode | null; autoSaveBlanks: boolean }

function parsePreferences(raw: unknown): AnswerPreferences {
  const value = raw as { version?: unknown; source?: unknown; autoSaveBlanks?: unknown } | undefined;
  return {
    source: value?.version === 1 && isSource(value.source) ? value.source : null,
    autoSaveBlanks: value?.version === 1 && value.autoSaveBlanks === true,
  };
}

export async function readAnswerPreferences(): Promise<AnswerPreferences> {
  await privateStorageReady;
  const record = await chrome.storage.local.get(ANSWER_PREFERENCES_KEY);
  return parsePreferences(record[ANSWER_PREFERENCES_KEY]);
}

export function answerSourceChanged(change?: chrome.storage.StorageChange): boolean {
  return Boolean(change && parsePreferences(change.oldValue).source !== parsePreferences(change.newValue).source);
}

// Serialize read-modify-write across tabs so changing one preference preserves the other.
let pendingUpdate = Promise.resolve();
function updatePreferences(patch: Partial<AnswerPreferences>): Promise<void> {
  const update = pendingUpdate.then(async () => {
    const current = await readAnswerPreferences();
    await chrome.storage.local.set({ [ANSWER_PREFERENCES_KEY]: { version: 1, ...current, ...patch } });
  });
  pendingUpdate = update.catch(() => {});
  return update;
}

/** Only the user's selected mode and public booleans leave the background; no provider is contacted. */
export async function readAnswerSourcesStatus(): Promise<AnswerSourcesStatus> {
  const [bank, ai, settings, preferences] = await Promise.all([readQuestionBankStatus(), readApiStatus(), readStoredSettings(), readAnswerPreferences()]);
  return {
    selection: preferences.source,
    autoSaveBlanks: preferences.autoSaveBlanks,
    bank: { configured: bank.configured, authorized: bank.authorized },
    ai: {
      configured: ai.configured,
      authorized: ai.authorized,
      enabled: isFeatureEnabled(settings, 'ai-answer'),
      supportsImages: ai.supportsImages === true,
    },
  };
}

export const answerSourceRoutes: BackgroundRoutes = {
  'toolbox:question-answer:sources': { access: 'public', platforms: ['chaoxing', 'zjooc'], handle: async (_message, sender) => {
    if (senderPlatform(sender) === 'zjooc' && sender.frameId !== 0) throw new Error('仅浙学顶层页面可读取答题来源。');
    try { return await readAnswerSourcesStatus(); }
    catch { throw new Error('无法读取答题来源配置，请重新检查；若仍失败，请重新加载扩展并刷新页面。'); }
  } },
  'toolbox:question-answer:select-source': { access: 'top-page', platforms: ['chaoxing', 'zjooc'], handle: async message => {
    if (!isSource(message.source)) throw new Error('请选择有效的答题来源。');
    await updatePreferences({ source: message.source });
  } },
  'toolbox:question-answer:auto-save-blanks': { access: 'top-page', platforms: ['chaoxing'], handle: async message => {
    if (typeof message.enabled !== 'boolean') throw new Error('填空题自动保存设置无效。');
    await updatePreferences({ autoSaveBlanks: message.enabled });
  } },
};

export function subscribeStoredAnswerSource(): void {
  chrome.storage.onChanged.addListener((changes, area) => {
    const change = changes[ANSWER_PREFERENCES_KEY];
    if (area !== 'local' || !change) return;
    if (answerSourceChanged(change)) {
      void broadcastPublic({ type: 'toolbox:question-answer:source-changed' }, ['chaoxing', 'zjooc']);
    } else if (parsePreferences(change.oldValue).autoSaveBlanks !== parsePreferences(change.newValue).autoSaveBlanks) {
      void broadcastPublic({ type: 'toolbox:question-answer:auto-save-blanks-changed' }, ['chaoxing']);
    }
  });
}
