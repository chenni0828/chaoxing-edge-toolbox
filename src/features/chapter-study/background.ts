import { broadcastPublic, isSupportedContent, privateStorageReady, type BackgroundRoutes } from '../../core/background-context';
import { readStoredSettings } from '../toolbox-settings/background';
import { isFeatureEnabled } from '../toolbox-settings/types';
import { readStudyCardLocation } from './adapters/chapter';
import { isStudyCardIdentity, isStudyId, isStudyPageRequest, isStudyPageResult, isStudyPreferences, isStudySession, isStudyProgress, progressMatches, STUDY_CANCEL, STUDY_PORT, STUDY_WAKE } from './protocol';
import { normalizeStudyPreferences, STUDY_SETTINGS_KEY, type StudyCardIdentity, type StudyPageRequest, type StudyPageResult, type StudyTarget, type StudyProgressReporter, type StudyQuizEvent, type StudyScanResult } from './types';

const sessionPrefix = (tabId: number) => `chapter-study.session.${tabId}`;
const sessionKey = (tabId: number, courseKey: string) => `${sessionPrefix(tabId)}.${encodeURIComponent(courseKey)}`;
const broadcastCancel = async (tabId: number, runId: string) => { await chrome.tabs.sendMessage(tabId, { type: STUDY_CANCEL, runId }).catch(() => undefined); };
export const studyRoutes: BackgroundRoutes = {
  'toolbox:study:preferences:read': { access: 'public', platforms: ['chaoxing'], handle: async () => {
    await privateStorageReady;
    const stored = await chrome.storage.local.get(STUDY_SETTINGS_KEY);
    return normalizeStudyPreferences(stored[STUDY_SETTINGS_KEY]);
  } },
  'toolbox:study:preferences:write': { access: 'public', platforms: ['chaoxing'], handle: async (message) => {
    if (!isStudyPreferences(message.preferences)) throw new Error('无效的章节学习设置。');
    await chrome.storage.local.set({ [STUDY_SETTINGS_KEY]: message.preferences });
  } },
  'toolbox:study:cancel': { access: 'top-page', platforms: ['chaoxing'], handle: async (message, sender) => {
    if (!isStudyId(message.runId)) throw new Error('无效的章节学习任务。');
    await broadcastCancel(sender.tab!.id!, message.runId);
  } },
  'toolbox:study:session:read': { access: 'top-page', platforms: ['chaoxing'], handle: async (message, sender) => {
    if (typeof message.courseKey !== 'string' || message.courseKey.length > 300) throw new Error('无效的章节学习课程。');
    const tabId = sender.tab!.id!;
    const key = sessionKey(tabId, message.courseKey);
    const stored = (await chrome.storage.session.get(key))[key];
    if (isStudySession(stored) && stored.courseKey === message.courseKey) return stored;
    // Migrate the previous single-course slot without discarding another course's state.
    const legacyKey = sessionPrefix(tabId);
    const legacy = (await chrome.storage.session.get(legacyKey))[legacyKey];
    if (!isStudySession(legacy) || legacy.courseKey !== message.courseKey) return undefined;
    await chrome.storage.session.set({ [key]: legacy });
    await chrome.storage.session.remove(legacyKey);
    return legacy;
  } },
  'toolbox:study:session:write': { access: 'top-page', platforms: ['chaoxing'], handle: async (message, sender) => {
    if (!isStudySession(message.session)) throw new Error('无效的章节学习运行状态。');
    await chrome.storage.session.set({ [sessionKey(sender.tab!.id!, message.session.courseKey)]: message.session });
  } },
};

interface PagePending {
  command: StudyPageRequest; resolve(result: StudyPageResult): void; reject(error: Error): void;
  progress?: StudyProgressReporter;
  quiz?: StudyQuizEvent;
  ownerRequestId?: string;
  timer?: ReturnType<typeof setTimeout>;
}
interface HubResult { result?: unknown; error?: string }
interface Peer {
  port: chrome.runtime.Port; connected: boolean; frameId: number; documentId?: string;
  card?: StudyCardIdentity;
  expiry?: ReturnType<typeof setTimeout>;
  authorized: Map<string, StudyCardIdentity & { documentKey: string; jobId: string }>;
  pending: Map<string, PagePending>;
  requests: Map<string, Promise<HubResult>>;
}

function sameCard(source: Partial<StudyCardIdentity> | undefined, active: StudyCardIdentity): boolean {
  return source?.chapterId === active.chapterId && source.cardIndex === active.cardIndex;
}

/** Only the tab's top content script may dispatch; frame identities come from Chrome. */
export function installStudyBroker(): void {
  const tabs = new Map<number, Map<number, Peer>>();
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  const refreshHeartbeat = () => {
    const busy = [...tabs.values()].some(peers => [...peers.values()].some(peer => peer.pending.size));
    if (busy && !heartbeat) heartbeat = setInterval(() => {
      for (const peers of tabs.values()) for (const peer of peers.values()) if (peer.connected) {
        // Receiving pong traffic keeps the worker alive even while content-page timers are throttled.
        try { peer.port.postMessage({ kind: 'heartbeat' }); } catch { /* onDisconnect starts bounded recovery. */ }
      }
    }, 15000);
    if (!busy && heartbeat) { clearInterval(heartbeat); heartbeat = undefined; }
  };
  const failPeer = (peer: Peer, error: Error) => {
    clearTimeout(peer.expiry);
    for (const pending of peer.pending.values()) { clearTimeout(pending.timer); pending.reject(error); }
    peer.pending.clear();
    refreshHeartbeat();
  };
  const postPending = (peer: Peer, id: string, pending: PagePending) => {
    if (!peer.connected) return;
    if (pending.command.action !== 'run') pending.timer = setTimeout(() => {
      peer.pending.delete(id); pending.reject(new Error('页面连接超时，请重试。')); refreshHeartbeat();
    }, 4000);
    try { peer.port.postMessage({ kind: 'page-request', id, request: pending.command }); }
    catch {
      clearTimeout(pending.timer);
      pending.timer = undefined;
      if (pending.command.action === 'inspect') {
        peer.pending.delete(id);
        pending.reject(new Error('任务框架尚未就绪。'));
        refreshHeartbeat();
      }
    }
  };
  const request = (peer: Peer, command: StudyPageRequest, progress?: StudyProgressReporter, ownerRequestId?: string): Promise<StudyPageResult> => new Promise((resolve, reject) => {
    const id = crypto.randomUUID();
    const pending: PagePending = { command, resolve, reject, progress, ownerRequestId };
    peer.pending.set(id, pending);
    postPending(peer, id, pending);
    refreshHeartbeat();
  });
  const scan = async (peers: Map<number, Peer>, selection: unknown): Promise<StudyScanResult> => {
    if (!isStudyCardIdentity(selection)) throw new Error('当前章节卡片尚未就绪。');
    const card = { chapterId: selection.chapterId, cardIndex: selection.cardIndex };
    // Give freshly injected/reconnected frames time to register before authenticating their own snapshots.
    await new Promise(resolve => setTimeout(resolve, 400));
    const results = await Promise.allSettled([...peers.values()].filter(peer => peer.connected).map(async peer => ({ peer, result: await request(peer, { action: 'inspect' }) })));
    const live = results.flatMap(result => {
      if (result.status !== 'fulfilled') return [];
      const { peer, result: response } = result.value;
      return response.ok && response.snapshot && peers.get(peer.frameId) === peer && peer.connected
        ? [{ peer, snapshot: response.snapshot }] : [];
    });
    const targets: StudyTarget[] = [];
    for (const source of peers.values()) source.authorized.clear();
    const scoped = live.filter(({ snapshot }) => sameCard(snapshot, card));
    const cards = scoped.filter(({ peer }) => peer.frameId !== 0 && sameCard(peer.card, card));
    if (cards.length !== 1) return { targets, cardReady: false, warnings: [], unmatchedJobIds: [] };
    const { snapshot: activeCard } = cards[0];
    const unscoped = live.filter(({ snapshot }) => snapshot.cardIndex === undefined
      && (snapshot.chapterId === undefined || snapshot.chapterId === card.chapterId));
    const finished = new Set(scoped.flatMap(({ snapshot }) => snapshot.finishedJobIds ?? []));
    const inventory = new Set(activeCard.attachmentJobIds);
    for (const { peer, snapshot } of unscoped) {
      if (peer.frameId === 0) continue;
      for (const job of snapshot.finishedJobIds ?? []) if (inventory.has(job)) finished.add(job);
    }
    const allowedJobs = new Set(activeCard.attachmentJobIds?.filter(jobId => !finished.has(jobId)));
    const seen = new Set<string>();
    const matchedJobs = new Set<string>();
    const warnings = new Set<string>();
    for (const { peer: source, snapshot } of [...scoped, ...unscoped]) {
      const confirmedScope = sameCard(snapshot, card);
      if (confirmedScope && snapshot.warning) warnings.add(snapshot.warning);
      for (const task of snapshot.tasks) {
        if ((!confirmedScope && !allowedJobs.has(task.jobId)) || seen.has(task.key) || finished.has(task.jobId)) continue;
        seen.add(task.key);
        const isTaskPoint = task.isTaskPoint || allowedJobs.has(task.jobId);
        if (isTaskPoint) {
          matchedJobs.add(task.jobId);
          if (activeCard.cardReady) source.authorized.set(task.key, { ...card, documentKey: snapshot.documentKey, jobId: task.jobId });
        }
        targets.push({ ...task, isTaskPoint, frameId: source.frameId, documentId: source.documentId, documentKey: snapshot.documentKey });
      }
    }
    const unsupportedJobs = (activeCard.unsupportedJobs ?? [])
      .filter(item => allowedJobs.has(item.jobId) && !matchedJobs.has(item.jobId) && !finished.has(item.jobId));
    const unsupportedJobIds = new Set(unsupportedJobs.map(item => item.jobId));
    return { targets, cardReady: activeCard.cardReady, warnings: [...warnings],
      ...(finished.size ? { finishedJobIds: [...finished] } : {}),
      ...(activeCard.attachmentInventoryReady ? { pendingJobIds: [...allowedJobs] } : {}),
      ...(unsupportedJobs.length ? { unsupportedJobs } : {}),
      unmatchedJobIds: [...allowedJobs].filter(jobId => !matchedJobs.has(jobId) && !unsupportedJobIds.has(jobId)) };
  };
  chrome.runtime.onConnect.addListener(port => {
    if (port.name !== STUDY_PORT || !port.sender || !isSupportedContent(port.sender, 'chaoxing')) return;
    const tabId = port.sender.tab!.id!;
    const frameId = port.sender.frameId ?? -1;
    if (frameId < 0) { port.disconnect(); return; }
    const peers = tabs.get(tabId) ?? new Map<number, Peer>();
    tabs.set(tabId, peers);
    const previous = peers.get(frameId);
    // Only a stable Chrome document ID permits reusing pending work across a new port.
    const reusable = previous && Boolean(port.sender.documentId) && previous.documentId === port.sender.documentId;
    const peer: Peer = reusable ? previous : { port, connected: true, frameId, documentId: port.sender.documentId,
      card: readStudyCardLocation(port.sender.url),
      pending: new Map(), authorized: new Map(), requests: new Map() };
    if (previous) {
      clearTimeout(previous.expiry);
      if (!reusable) { previous.connected = false; failPeer(previous, new Error('任务框架已更换，请重新扫描。')); }
      if (previous.port !== port) { const oldPort = previous.port; previous.port = port; peer.port = port; try { oldPort.disconnect(); } catch { /* Already gone. */ } }
    }
    peer.port = port; peer.connected = true;
    peers.set(frameId, peer);
    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError;
      if (peer.port !== port) return;
      peer.connected = false;
      for (const [id, pending] of peer.pending) {
        clearTimeout(pending.timer);
        pending.timer = undefined;
        // This scan can exclude the detached frame. Later scans will read its replacement.
        if (pending.command.action === 'inspect') {
          peer.pending.delete(id);
          pending.reject(new Error('任务框架尚未就绪。'));
        }
      }
      refreshHeartbeat();
      peer.expiry = setTimeout(() => {
        if (peer.connected || peers.get(frameId) !== peer) return;
        peers.delete(frameId);
        if (!peers.size) tabs.delete(tabId);
        failPeer(peer, new Error('任务框架连接恢复超时，已暂停。'));
      }, 30000);
    });
    port.onMessage.addListener((message: unknown) => {
      if (peer.port !== port || !message || typeof message !== 'object') return;
      const value = message as Record<string, unknown>;
      if (value.kind === 'hello') { try { port.postMessage({ kind: 'ready' }); } catch { /* Reconnecting. */ } return; }
      if (value.kind === 'pong') return;
      if (value.kind === 'page-progress' && isStudyId(value.id) && isStudyProgress(value.progress)) {
        const pending = peer.pending.get(value.id);
        if (pending && progressMatches(value.progress, pending.command)) {
          const event = value.progress;
          if (event.phase === 'quiz-request' || event.phase === 'quiz-cancel') {
            if ((pending.quiz?.sequence ?? 0) > event.sequence) return;
            pending.quiz = event;
          }
          pending.progress?.(event);
        }
        return;
      }
      if (value.kind === 'page-response' && isStudyId(value.id) && isStudyPageResult(value.result)) {
        const pending = peer.pending.get(value.id);
        if (pending) { clearTimeout(pending.timer); peer.pending.delete(value.id); pending.resolve(value.result); refreshHeartbeat(); }
        return;
      }
      if (frameId !== 0 || !isStudyId(value.id) || value.kind !== 'request') return;
      const ownerRequestId = value.id;
      const reply = ({ result, error }: HubResult) => {
        if (!peer.connected) return;
        try { peer.port.postMessage({ kind: 'response', id: value.id, result, error }); } catch { /* Top document left. */ }
      };
      const execute = async () => {
        if (peers.get(frameId) !== peer) throw new Error('章节页面已更换。');
        if (value.operation === 'cancel' && isStudyId(value.runId)) {
          // Cancellation must also reach documents whose ports are currently disconnected.
          await broadcastCancel(tabId, value.runId);
          await Promise.allSettled([...peers.values()].filter(target => target.connected).map(target => request(target, { action: 'cancel', runId: value.runId as string })));
          return true;
        }
        if (!isFeatureEnabled(await readStoredSettings(), 'chapter-study')) throw new Error('章节学习已关闭。');
        if (peers.get(frameId) !== peer) throw new Error('章节页面已更换。');
        if (value.operation === 'ping') return true;
        if (value.operation === 'scan') return scan(peers, value);
        if (value.operation === 'quiz-reply' && Number.isSafeInteger(value.frameId) && isStudyPageRequest(value.request) && value.request.action === 'quiz-reply') {
          const command = value.request;
          const target = peers.get(value.frameId as number);
          const current = target?.documentId === value.documentId && target && [...target.pending.values()].some(entry => {
            const event = entry.quiz;
            return event?.phase === 'quiz-request' && event.quizId === command.quizId && event.documentKey === command.documentKey
              && event.runId === command.runId && event.taskKey === command.taskKey;
          });
          // A restart can deliver this reply before the run has reattached. The reattached quiz request replays its cached answer.
          if (current && target) await request(target, command);
          return true;
        }
        if (value.operation === 'configure' && isStudyPreferences(value.preferences)) {
          const preferences = value.preferences;
          await Promise.allSettled([...peers.values()].filter(target => target.connected).map(target => request(target, { action: 'configure', preferences })));
          return true;
        }
        if (value.operation === 'run' && Number.isSafeInteger(value.frameId) && isStudyPageRequest(value.request) && value.request.action === 'run') {
          if (!isStudyCardIdentity(value)) throw new Error('当前章节卡片尚未就绪。');
          const command = value.request;
          const progress: StudyProgressReporter = progress => {
            if (!peer.connected || peers.get(frameId) !== peer) return;
            try { peer.port.postMessage({ kind: 'progress', id: value.id, progress }); } catch { /* Replayed by the frame after reconnecting. */ }
          };
          // A restarted worker has no peers/authorization yet; wait briefly for same-document registrations.
          const deadline = Date.now() + 3000;
          while (!peers.has(value.frameId as number) && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 100));
          if (peers.get(frameId) !== peer) throw new Error('章节页面已更换。');
          const target = peers.get(value.frameId as number);
          if (!target || target.documentId !== value.documentId) throw new Error('任务框架已更换，请重新扫描。');
          if (!sameCard(target.authorized.get(command.taskKey), value)) {
            // Completed jobs may disappear from attachments before a worker restart. Querying an exact
            // document/run/task cache can recover their result, but must never initialize a new task.
            const cached = await request(target, { ...command, resumeOnly: true }, progress, ownerRequestId);
            if (peers.get(frameId) !== peer || peers.get(target.frameId) !== target) throw new Error('任务框架已更换，请重新扫描。');
            if (!cached.cacheMiss) {
              if (!cached.ok || !cached.outcome) throw new Error(cached.error ?? '任务未返回有效结果。');
              return cached.outcome;
            }
            await scan(peers, value);
          }
          if (peers.get(frameId) !== peer || peers.get(target.frameId) !== target) throw new Error('任务框架已更换，请重新扫描。');
          const authorization = target.authorized.get(command.taskKey);
          if (!authorization || !sameCard(authorization, value) || authorization.documentKey !== command.documentKey) {
            throw new Error('任务不在当前卡片已验证的任务点中，请重新扫描。');
          }
          const result = await request(target, { ...command, resumeOnly: false, verifiedJobId: authorization.jobId }, progress, ownerRequestId);
          if (!result.ok || !result.outcome) throw new Error(result.error ?? '任务未返回有效结果。');
          return result.outcome;
        }
        throw new Error('无效的章节学习命令。');
      };
      let operation = peer.requests.get(value.id);
      if (operation && value.operation === 'run') {
        const target = peers.get(value.frameId as number);
        for (const pending of target?.pending.values() ?? []) {
          if (pending.ownerRequestId === ownerRequestId && pending.quiz) pending.progress?.(pending.quiz);
        }
      }
      if (!operation) {
        operation = execute().then(result => ({ result })).catch(error => ({ error: error instanceof Error ? error.message : '章节学习操作失败。' }));
        peer.requests.set(value.id, operation);
        if (peer.requests.size > 200) peer.requests.delete(peer.requests.keys().next().value!);
      }
      void operation.then(reply);
    });
    for (const [id, pending] of peer.pending) postPending(peer, id, pending);
    if (frameId === 0) void chrome.tabs.sendMessage(tabId, { type: STUDY_WAKE }).catch(() => undefined);
    void chrome.storage.local.get(STUDY_SETTINGS_KEY).then(stored => {
      if (!peer.connected || peer.port !== port || peers.get(frameId) !== peer) return;
      return request(peer, { action: 'configure', preferences: normalizeStudyPreferences(stored[STUDY_SETTINGS_KEY]) });
    }).catch(() => undefined);
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes[STUDY_SETTINGS_KEY]) void broadcastPublic({
      type: 'toolbox:study:preferences:changed', preferences: normalizeStudyPreferences(changes[STUDY_SETTINGS_KEY].newValue),
    }, ['chaoxing']);
  });
  chrome.tabs.onRemoved.addListener(tabId => {
    const peers = tabs.get(tabId);
    tabs.delete(tabId);
    for (const peer of peers?.values() ?? []) failPeer(peer, new Error('学习标签页已关闭。'));
    const prefix = sessionPrefix(tabId);
    void chrome.storage.session.get(null).then(stored => chrome.storage.session.remove(Object.keys(stored).filter(key => key === prefix || key.startsWith(`${prefix}.`))));
  });
}
