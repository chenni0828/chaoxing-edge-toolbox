import { broadcastPublic, privateStorageReady, senderPlatform, type BackgroundRoutes } from '../../core/background-context';
import { readApiStatus } from '../api-settings/background';
import { readQuestionBankStatus } from '../question-bank/background';
import { readStoredSettings } from '../toolbox-settings/background';
import { isFeatureEnabled } from '../toolbox-settings/types';
import { clearSessionCache, countSessionCache } from './session-cache';
import { ANSWER_PREFERENCES_KEY, type AnswerSourceMode, type AnswerSourcesStatus } from './types';

const isSource = (value: unknown): value is AnswerSourceMode => value === 'ai' || value === 'bank' || value === 'prefer-bank';

interface AnswerPreferences { source: AnswerSourceMode | null; autoSaveBlanks: boolean; autoNextQuestion: boolean; sessionCache: boolean }

const AUTO_NEXT_RUN_KEY = 'toolbox.question-answer.auto-next-run.v1';
const AUTO_NEXT_TTL_MS = 90_000;

interface AutoNextRunEntry {
  examKey: string;
  fromIndex: string;
  expiresAt: number;
}

function parsePreferences(raw: unknown): AnswerPreferences {
  const value = raw as { version?: unknown; source?: unknown; autoSaveBlanks?: unknown; autoNextQuestion?: unknown; sessionCache?: unknown } | undefined;
  return {
    source: value?.version === 1 && isSource(value.source) ? value.source : null,
    autoSaveBlanks: value?.version === 1 && value.autoSaveBlanks === true,
    autoNextQuestion: value?.version === 1 && value.autoNextQuestion === true,
    sessionCache: value?.version === 1 ? value.sessionCache !== false : true,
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

let pendingAutoNext = Promise.resolve();
function withAutoNextStore<T>(operation: (store: Record<string, AutoNextRunEntry>) => Promise<T> | T): Promise<T> {
  const run = pendingAutoNext.then(async () => {
    const record = await chrome.storage.session.get(AUTO_NEXT_RUN_KEY);
    const raw = record[AUTO_NEXT_RUN_KEY];
    const now = Date.now();
    const store: Record<string, AutoNextRunEntry> = {};
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
      for (const [tabKey, entry] of Object.entries(raw as Record<string, unknown>)) {
        const item = entry as Partial<AutoNextRunEntry> | undefined;
        if (item && typeof item.examKey === 'string' && typeof item.fromIndex === 'string'
          && typeof item.expiresAt === 'number' && item.expiresAt > now) {
          store[tabKey] = { examKey: item.examKey, fromIndex: item.fromIndex, expiresAt: item.expiresAt };
        }
      }
    }
    const result = await operation(store);
    await chrome.storage.session.set({ [AUTO_NEXT_RUN_KEY]: store });
    return result;
  });
  pendingAutoNext = run.then(() => undefined, () => {});
  return run;
}

/** Only the user's selected mode and public booleans leave the background; no provider is contacted. */
export async function readAnswerSourcesStatus(): Promise<AnswerSourcesStatus> {
  const [bank, ai, settings, preferences, cacheCount] = await Promise.all([
    readQuestionBankStatus(),
    readApiStatus(),
    readStoredSettings(),
    readAnswerPreferences(),
    countSessionCache().catch(() => 0),
  ]);
  return {
    selection: preferences.source,
    autoSaveBlanks: preferences.autoSaveBlanks,
    autoNextQuestion: preferences.autoNextQuestion,
    sessionCache: preferences.sessionCache,
    sessionCacheCount: cacheCount,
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
  'toolbox:question-answer:auto-next-question': { access: 'top-page', platforms: ['chaoxing'], handle: async message => {
    if (typeof message.enabled !== 'boolean') throw new Error('单题模式自动下一题设置无效。');
    await updatePreferences({ autoNextQuestion: message.enabled });
  } },
  'toolbox:question-answer:session-cache': { access: 'top-page', platforms: ['chaoxing', 'zjooc'], handle: async message => {
    if (typeof message.enabled !== 'boolean') throw new Error('会话缓存设置无效。');
    await updatePreferences({ sessionCache: message.enabled });
  } },
  'toolbox:question-answer:session-cache:clear': { access: 'top-page', platforms: ['chaoxing', 'zjooc'], handle: async () => {
    await clearSessionCache('all');
    void broadcastPublic({ type: 'toolbox:question-answer:session-cache-changed' }, ['chaoxing', 'zjooc']);
  } },
  'toolbox:question-answer:auto-next:arm': { access: 'top-page', platforms: ['chaoxing'], handle: async (message, sender) => {
    const tabId = sender.tab?.id;
    if (tabId === undefined) return;
    if (typeof message.examKey !== 'string' || !message.examKey || typeof message.fromIndex !== 'string') {
      throw new Error('自动下一题续答参数无效。');
    }
    await withAutoNextStore(store => {
      store[String(tabId)] = { examKey: message.examKey as string, fromIndex: message.fromIndex as string, expiresAt: Date.now() + AUTO_NEXT_TTL_MS };
    });
  } },
  'toolbox:question-answer:auto-next:peek': { access: 'top-page', platforms: ['chaoxing'], handle: async (_message, sender) => {
    const tabId = sender.tab?.id;
    if (tabId === undefined) return null;
    return await withAutoNextStore(store => {
      const entry = store[String(tabId)];
      return entry ? { examKey: entry.examKey, fromIndex: entry.fromIndex } : null;
    });
  } },
  'toolbox:question-answer:auto-next:clear': { access: 'top-page', platforms: ['chaoxing'], handle: async (_message, sender) => {
    const tabId = sender.tab?.id;
    if (tabId === undefined) return;
    await withAutoNextStore(store => {
      delete store[String(tabId)];
    });
  } },
};

export function subscribeStoredAnswerSource(): void {
  chrome.storage.onChanged.addListener((changes, area) => {
    const change = changes[ANSWER_PREFERENCES_KEY];
    if (area !== 'local' || !change) return;
    const oldPrefs = parsePreferences(change.oldValue);
    const newPrefs = parsePreferences(change.newValue);
    if (answerSourceChanged(change)) {
      void broadcastPublic({ type: 'toolbox:question-answer:source-changed' }, ['chaoxing', 'zjooc']);
    }
    if (oldPrefs.autoSaveBlanks !== newPrefs.autoSaveBlanks) {
      void broadcastPublic({ type: 'toolbox:question-answer:auto-save-blanks-changed' }, ['chaoxing']);
    }
    if (oldPrefs.autoNextQuestion !== newPrefs.autoNextQuestion) {
      void broadcastPublic({ type: 'toolbox:question-answer:auto-next-question-changed' }, ['chaoxing']);
    }
    if (oldPrefs.sessionCache !== newPrefs.sessionCache) {
      void broadcastPublic({ type: 'toolbox:question-answer:session-cache-changed' }, ['chaoxing', 'zjooc']);
    }
  });
  chrome.tabs.onRemoved.addListener(tabId => {
    void withAutoNextStore(store => {
      delete store[String(tabId)];
    }).catch(() => {});
  });
}
