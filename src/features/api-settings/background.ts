import { broadcastPublic, privateStorageReady, type BackgroundRoutes } from '../../core/background-context';
import { requestChatCompletion, requestModelList } from './model-client';
import { API_SETTINGS_KEY, apiOrigin, emptyApiConfig, normalizeApiConfig, normalizeApiEndpoint, validateApiConfig, validateApiCredentials, type ApiConfig, type ApiStatus } from './types';
import { QUESTION_BANK_ORIGIN, QUESTION_BANK_SETTINGS_KEY, normalizeQuestionBankConfig } from '../question-bank/types';
import { waitForProvider } from '../answer-pacing/background';
import { PACING_SETTINGS_KEY } from '../answer-pacing/types';

async function releaseApiOrigin(endpoint: string): Promise<void> {
  const origin = apiOrigin(endpoint);
  if (origin === QUESTION_BANK_ORIGIN) {
    const record = await chrome.storage.local.get(QUESTION_BANK_SETTINGS_KEY);
    if (normalizeQuestionBankConfig(record[QUESTION_BANK_SETTINGS_KEY]).token) return;
  }
  await chrome.permissions.remove({ origins: [origin] });
}

export async function readStoredApiConfig(): Promise<ApiConfig> {
  await privateStorageReady;
  const record = await chrome.storage.local.get(API_SETTINGS_KEY);
  return normalizeApiConfig(record[API_SETTINGS_KEY]);
}

export async function requireApiConfig(): Promise<ApiConfig> {
  const config = await readStoredApiConfig();
  validateApiConfig(config);
  const granted = await chrome.permissions.contains({ origins: [apiOrigin(config.endpoint)] });
  if (!granted) throw new Error('尚未授权 API 域名，请前往 API 设置重新保存并授权。');
  return config;
}

export async function readApiStatus(): Promise<ApiStatus> {
  const config = await readStoredApiConfig();
  try { validateApiConfig(config); } catch {
    return { configured: false, authorized: false, model: '', supportsImages: false, message: '尚未配置 API，请填写完整接口地址、Key 和模型。' };
  }
  const authorized = await chrome.permissions.contains({ origins: [apiOrigin(config.endpoint)] });
  return {
    configured: true,
    authorized,
    model: config.model,
    supportsImages: config.supportsImages === true,
    message: authorized ? 'API 已配置，连接状态可在设置页手动检查。' : 'API 域名尚未授权，请前往设置重新保存并授权。',
  };
}

let testing = false;
let activeTest: AbortController | undefined;
let activeModelsFetch: AbortController | undefined;
let configWrites = 0;
let mutationTail = Promise.resolve();

/** Serialize API saves and joint restores, and cancel a test before it can use stale credentials. */
export function withApiConfigMutation<T>(operation: () => Promise<T>): Promise<T> {
  configWrites += 1;
  activeTest?.abort();
  activeModelsFetch?.abort();
  const result = mutationTail.then(operation);
  mutationTail = result.then(() => undefined, () => undefined);
  return result.finally(() => { configWrites -= 1; });
}

export const apiSettingsRoutes: BackgroundRoutes = {
  'toolbox:api:status': { access: 'public', platforms: ['chaoxing'], handle: async () => readApiStatus() },
  'toolbox:api:read': { access: 'options', handle: async () => readStoredApiConfig() },
  'toolbox:api:save': { access: 'options', handle: async (message) => withApiConfigMutation(async () => {
    if (!message.config || typeof message.config !== 'object') throw new Error('无效的 API 设置。');
    const config = normalizeApiConfig(message.config);
    validateApiConfig(config);
    if (!await chrome.permissions.contains({ origins: [apiOrigin(config.endpoint)] })) throw new Error('请先授权填写的 API 域名。');
    await privateStorageReady;
    const previous = await readStoredApiConfig();
    await chrome.storage.local.set({ [API_SETTINGS_KEY]: config });
    try {
      if (previous.endpoint && apiOrigin(previous.endpoint) !== apiOrigin(config.endpoint)) {
        await releaseApiOrigin(previous.endpoint);
      }
    } catch { /* Malformed old records or required site permissions do not invalidate the saved config. */ }
  }) },
  'toolbox:api:clear': { access: 'options', handle: async () => withApiConfigMutation(async () => {
    await privateStorageReady;
    const previous = await readStoredApiConfig();
    await chrome.storage.local.set({ [API_SETTINGS_KEY]: emptyApiConfig() });
    if (previous.endpoint) { try { await releaseApiOrigin(previous.endpoint); } catch { /* The stored key was still cleared. */ } }
  }) },
  'toolbox:api:models': { access: 'options', handle: async (message) => {
    const endpoint = typeof message.endpoint === 'string' ? normalizeApiEndpoint(message.endpoint) : '';
    const apiKey = typeof message.apiKey === 'string' ? message.apiKey.trim() : '';
    validateApiCredentials({ endpoint, apiKey });
    if (!await chrome.permissions.contains({ origins: [apiOrigin(endpoint)] })) throw new Error('请先授权填写的 API 域名。');
    activeModelsFetch?.abort();
    const abort = new AbortController();
    activeModelsFetch = abort;
    // Active-task extension API calls keep this short metadata request alive.
    const keepAlive = setInterval(() => { void chrome.runtime.getPlatformInfo().catch(() => undefined); }, 15000);
    try {
      return await requestModelList({ endpoint, apiKey }, abort.signal);
    } finally {
      clearInterval(keepAlive);
      if (activeModelsFetch === abort) activeModelsFetch = undefined;
    }
  } },
  'toolbox:api:test': { access: 'options', handle: async () => {
    if (testing) throw new Error('正在检查连接，请稍候。');
    if (configWrites) throw new Error('正在恢复或保存配置，请完成后再测试连接。');
    testing = true;
    const abort = new AbortController();
    activeTest = abort;
    const started = Date.now();
    try {
      const config = await requireApiConfig();
      if (abort.signal.aborted) throw new Error('配置已更改，连接测试已取消。');
      // Active-task extension API calls keep this explicit short check alive.
      const keepAlive = setInterval(() => { void chrome.runtime.getPlatformInfo().catch(() => undefined); }, 15000);
      try {
        await waitForProvider('ai', abort.signal);
        await requestChatCompletion(config, [
          { role: 'system', content: '你正在进行 API 连通性检查，请简短回答。' },
          { role: 'user', content: '请只回复：连接成功。' },
        ], abort.signal);
        return { message: '连接成功，模型已返回正文。', latencyMs: Date.now() - started };
      } finally { clearInterval(keepAlive); }
    } finally { testing = false; if (activeTest === abort) activeTest = undefined; }
  } },
};

export function subscribeStoredApi(): void {
  const changed = () => { void broadcastPublic({ type: 'toolbox:api:changed' }, ['chaoxing', 'zjooc']); };
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && (changes[API_SETTINGS_KEY] || changes[QUESTION_BANK_SETTINGS_KEY] || changes[PACING_SETTINGS_KEY])) activeTest?.abort();
    if (area === 'local' && changes[API_SETTINGS_KEY]) {
      activeModelsFetch?.abort();
      changed();
    }
  });
  chrome.permissions.onRemoved.addListener(() => { activeTest?.abort(); activeModelsFetch?.abort(); changed(); });
  chrome.permissions.onAdded.addListener(changed);
}
