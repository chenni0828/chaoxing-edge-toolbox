import { QUICK_LOOKUP_PORT, type QuickLookupResult, type QuickLookupSource } from './types';

const cancelled = () => new DOMException('已取消查题。', 'AbortError');
const portGone = (error: unknown): boolean => error instanceof Error
  && /disconnected port|message port closed|extension context invalidated|receiving end does not exist/i.test(error.message);

export function runQuickLookup(
  query: string,
  source: QuickLookupSource,
  signal: AbortSignal,
  onProgress: (text: string) => void = () => {},
  onStatus: (text: string) => void = () => {},
): Promise<QuickLookupResult> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(cancelled()); return; }
    let port: chrome.runtime.Port;
    try { port = chrome.runtime.connect({ name: QUICK_LOOKUP_PORT }); }
    catch { reject(new Error('扩展后台连接已断开，请刷新页面后重试。')); return; }
    let done = false;
    const finish = (result?: QuickLookupResult, error?: Error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearInterval(heartbeat);
      signal.removeEventListener('abort', abort);
      try { port.disconnect(); } catch { /* Closed. */ }
      if (error) reject(error);
      else if (result) resolve(result);
      else reject(new Error('查题服务未返回结果。'));
    };
    const abort = () => {
      try { port.postMessage({ type: 'cancel' }); } catch { /* Closed. */ }
      finish(undefined, cancelled());
    };
    let timer = setTimeout(() => finish(undefined, new Error('查题连接超时，请重试。')), 45000);
    const touch = () => { clearTimeout(timer); timer = setTimeout(() => finish(undefined, new Error('查题连接超时，请重试。')), 45000); };
    const heartbeat = setInterval(() => {
      if (done) return;
      try { port.postMessage({ type: 'heartbeat' }); }
      catch { finish(undefined, new Error('查题连接中断，请重试。')); }
    }, 15000);
    signal.addEventListener('abort', abort, { once: true });
    port.onMessage.addListener((message: { type?: string; text?: string; result?: QuickLookupResult; error?: string }) => {
      if (done) return;
      touch();
      if (message.type === 'heartbeat') {
        try { port.postMessage({ type: 'pong' }); } catch { finish(undefined, new Error('查题连接中断，请重试。')); }
        return;
      }
      if (message.type === 'progress' && typeof message.text === 'string') onProgress(message.text);
      else if (message.type === 'status' && typeof message.text === 'string') onStatus(message.text);
      else if (message.type === 'result' && message.result) finish(message.result);
      else if (message.type === 'error') finish(undefined, new Error(message.error || '查题失败，请重试。'));
    });
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      if (!done) finish(undefined, new Error('查题连接已断开，请刷新页面后重试。'));
    });
    try { port.postMessage({ type: 'lookup', query, source }); }
    catch (error) { finish(undefined, portGone(error) ? new Error('扩展后台连接已断开，请刷新页面后重试。') : new Error('无法发起查题请求。')); }
  });
}
