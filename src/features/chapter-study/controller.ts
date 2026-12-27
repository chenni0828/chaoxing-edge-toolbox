import { isLegacyChapterStudyPage, observeChapterPage, readChapterPage, type ChapterPageSnapshot } from './adapters/chapter';
import { createVideoQuizSession, type ResolveVideoQuiz } from './video-quiz-answer';
import {
  defaultStudyPreferences, normalizeStudyPreferences,
  type ChapterTestOutcome, type StudyController, type StudyPreferences, type StudyRuntime, type StudySession, type StudyState, type StudyTarget, type StudyTaskType, type StudyNotice,
} from './types';

function isTaskTypeEnabled(type: StudyTaskType, preferences: StudyPreferences): boolean {
  if (type === 'video') return preferences.enableMedia !== false;
  if (type === 'courseware' || type === 'audio-ppt' || type === 'book') return preferences.enableCourseware !== false;
  if (type === 'hyperlink') return preferences.enableHyperlink !== false;
  return true;
}

export interface ChapterTestHandlerContext {
  runId: string; signal: AbortSignal; preferences: StudyPreferences; startedByUser: boolean; discoveryDeadline: number;
  findReloadedQuiz(signal: AbortSignal): Promise<StudyTarget | undefined>;
}
export type ChapterTestHandler = (target: StudyTarget, context: ChapterTestHandlerContext) => Promise<ChapterTestOutcome>;
export interface StudyDependencies {
  document: Document;
  isEnabled(): boolean;
  runtime: StudyRuntime;
  chapterTestHandler?: ChapterTestHandler;
  resolveVideoQuiz?: ResolveVideoQuiz;
}
interface Worker {
  abort: AbortController;
  runId: string;
  chapterId: string;
  frameKey: string;
  stage: 'loading' | 'navigation' | 'card' | 'scan' | 'task' | 'confirming';
  expectedChapterId?: string;
  retryDraftChapterId?: string;
}

class Attention extends Error {}

const cardDiscoveryTimeout = 30_000;
const directoryRefreshWait = 15_000;
const draftConfirmationWait = 4_000;
const draftPendingSuffix = '（已保存、待提交）';

interface CardWork {
  processed: Set<string>;
  processedJobs: Set<string>;
  incomplete: boolean;
  inventoryEmpty: boolean;
}

function interrupted(): Error { return new DOMException('章节学习已取消。', 'AbortError'); }

function delay(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(interrupted()); return; }
    const timer = setTimeout(() => { signal.removeEventListener('abort', aborted); resolve(); }, ms);
    const aborted = () => { clearTimeout(timer); reject(interrupted()); };
    signal.addEventListener('abort', aborted, { once: true });
  });
}

/** One tab owns the queue; frame workers only execute explicitly addressed tasks. */
export function createStudyController({ document: doc, isEnabled, runtime, chapterTestHandler, resolveVideoQuiz }: StudyDependencies): StudyController {
  const handleChapterTest: ChapterTestHandler = chapterTestHandler ?? (async () => ({ status: 'skipped', message: '章节测验需手动完成。' }));
  const listeners = new Set<(state: StudyState) => void>();
  const navigation = doc.defaultView?.performance.getEntriesByType?.('navigation')[0] as PerformanceNavigationTiming | undefined;
  // A reload keeps this round and restarts from the chapter that is open now; a fresh page
  // load without a stored session still starts from the configured learning mode.
  let pendingReload = navigation?.type === 'reload';
  let preferences = defaultStudyPreferences();
  let state: StudyState = { phase: 'disabled', running: false, message: '章节学习已关闭。', chapterTitle: '', completed: 0, skipped: [], preferences };
  let session: StudySession | undefined;
  let worker: Worker | undefined;
  let videoQuiz: ReturnType<typeof createVideoQuizSession> | undefined;
  let disposed = false;
  let pageHidden = false;
  let initialized = false;
  let enabled = isEnabled();
  let preferenceRevision = 0;
  let pendingWrite: Promise<void> | undefined;
  let evaluation = 0;
  let explicitResume = false;
  let resumeCurrent = false;
  let freshStart = false;
  let locallyPaused = false;
  let userStartRequested = false;
  let retryDraftChapterId: string | undefined;
  let manualPick: string | undefined;
  let draftMonitor: AbortController | undefined;

  function emit(update: Partial<StudyState>): void {
    if (disposed) return;
    state = { ...state, ...update, preferences: { ...preferences }, completed: session?.completed ?? 0, skipped: [...(session?.skipped ?? [])] };
    for (const listener of listeners) listener(getState());
  }

  function getState(): StudyState { return { ...state, preferences: { ...state.preferences }, skipped: [...state.skipped] }; }

  function notice(runId: string, kind: StudyNotice['kind'], eventId = '', message = ''): void {
    void runtime.notify?.({ runId, kind, eventId, message: message.slice(0, 500) }).catch(() => undefined);
  }

  function clearNotice(): void { if (session) notice(session.runId, 'clear'); }

  function stopDraftMonitor(): void {
    draftMonitor?.abort();
    draftMonitor = undefined;
  }

  function persist(): Promise<void> {
    if (!session) return Promise.resolve();
    const copy = { ...session, visited: [...session.visited], skipped: [...session.skipped],
      savedDrafts: session.savedDrafts?.map(draft => ({ ...draft })), pendingDraftCredit: session.pendingDraftCredit?.slice() };
    const write = pendingWrite ? pendingWrite.catch(() => {}).then(() => runtime.writeSession(copy)) : runtime.writeSession(copy);
    pendingWrite = write;
    return write.finally(() => { if (pendingWrite === write) pendingWrite = undefined; });
  }

  function cancelWorker(): void {
    if (!worker) return;
    const previous = worker;
    worker = undefined;
    previous.abort.abort();
    runtime.cancel(previous.runId);
    notice(previous.runId, 'clear');
  }

  function assertCurrent(current: Worker, checkFrame = true): ChapterPageSnapshot {
    if (disposed || pageHidden || worker !== current || current.abort.signal.aborted || !isEnabled()) throw interrupted();
    const page = readChapterPage(doc);
    if (!page || page.courseKey !== session?.courseKey) throw interrupted();
    if (current.stage !== 'navigation' && page.currentChapterId !== current.chapterId) throw interrupted();
    if (checkFrame && ['scan', 'task'].includes(current.stage) && page.frameKey !== current.frameKey) throw interrupted();
    return page;
  }

  async function waitForPage(current: Worker, predicate: (page: ChapterPageSnapshot) => boolean, timeout = 12000): Promise<ChapterPageSnapshot> {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      const page = assertCurrent(current, false);
      if (page.settled && predicate(page)) return page;
      await delay(100, current.abort.signal);
    }
    throw new Attention('章节或卡片没有加载完成，请检查页面后继续。');
  }

  function newSession(page: ChapterPageSnapshot): StudySession {
    return { courseKey: page.courseKey, runId: crypto.randomUUID(), anchorId: page.currentChapterId, startMode: preferences.startMode,
      visited: [], skipped: [], completed: 0, paused: false };
  }

  function rangeStart(page: ChapterPageSnapshot): number {
    if ((session?.startMode ?? preferences.startMode) === 'current-forward') {
      const first = page.chapters.findIndex(chapter => chapter.id === session?.anchorId);
      if (first < 0) throw new Attention('当前目录缺少本轮起点，请清除目录搜索或恢复完整目录后继续。');
      return first;
    }
    return 0;
  }

  function nextChapter(page: ChapterPageSnapshot, afterId?: string): string | undefined {
    let first = rangeStart(page);
    if (afterId) {
      const after = page.chapters.findIndex(chapter => chapter.id === afterId);
      if (after < 0) throw new Attention('当前章节不在目录中，请恢复完整目录后继续。');
      first = Math.max(first, after + 1);
    }
    return page.chapters.slice(first).find(chapter => !chapter.completed && !session?.visited.includes(chapter.id))?.id;
  }

  async function navigate(current: Worker, chapterId: string): Promise<ChapterPageSnapshot> {
    if (!session) throw interrupted();
    current.stage = 'navigation';
    current.expectedChapterId = chapterId;
    session.expectedChapterId = chapterId;
    await persist();
    assertCurrent(current, false);
    notice(current.runId, 'clear');
    const result = await runtime.page({ action: 'navigate', chapterId, runId: current.runId }, current.abort.signal);
    const latestPage = assertCurrent(current, false);
    if (!result.ok) {
      const errorText = result.error || '无法切换章节，请手动切换后继续。';
      const locked = /尚未解锁/.test(errorText);
      if (locked && (latestPage.breakingMode || preferences.chapterAnswerFinish === 'save' || session.savedDrafts?.length)) {
        throw new Attention('目标章节尚未解锁（当前课程为闯关/顺序解锁模式）。若前置章节测验仅暂存草稿，请先提交前置测验或在设置中将测验完成方式改为「答齐后提交」后再继续。');
      }
      throw new Attention(errorText);
    }
    const page = await waitForPage(current, value => value.currentChapterId === chapterId);
    current.chapterId = chapterId;
    current.frameKey = page.frameKey;
    current.expectedChapterId = undefined;
    session.expectedChapterId = undefined;
    session.lastChapterId = chapterId;
    await persist();
    return page;
  }

  async function selectCard(current: Worker, index: number): Promise<ChapterPageSnapshot> {
    let page = assertCurrent(current, false);
    if (page.activeCardIndex !== index) {
      current.stage = 'card';
      notice(current.runId, 'clear');
      const result = await runtime.page({ action: 'card', cardIndex: index, runId: current.runId }, current.abort.signal);
      assertCurrent(current, false);
      if (!result.ok) throw new Attention(result.error || '无法切换章节卡片，请检查页面后继续。');
      page = await waitForPage(current, value => value.activeCardIndex === index);
    }
    current.frameKey = page.frameKey;
    current.stage = 'scan';
    return page;
  }

  function recordSkip(message: string): void {
    const bounded = message.slice(0, 500);
    if (session && !session.skipped.includes(bounded)) session.skipped.push(bounded);
  }

  type Draft = NonNullable<StudySession['savedDrafts']>[number];

  function clearDrafts(chapterId: string, matches: (draft: Draft) => boolean): boolean {
    if (!session?.savedDrafts) return false;
    const removed = session.savedDrafts.filter(draft => draft.chapterId === chapterId && matches(draft));
    if (!removed.length) return false;
    session.savedDrafts = session.savedDrafts.filter(draft => !removed.includes(draft));
    const labels = new Set(removed.map(draft => draft.label));
    if (removed.some(draft => !draft.label) && !session.savedDrafts.some(draft => draft.chapterId === chapterId)) {
      const chapters = readChapterPage(doc)?.chapters ?? [];
      const title = chapters.find(chapter => chapter.id === chapterId)?.title;
      if (title && chapters.filter(chapter => chapter.title === title).length === 1) {
        for (const label of session.skipped) if (label.startsWith(title + '：') && label.endsWith(draftPendingSuffix)) labels.add(label);
      }
    }
    for (const draft of session.savedDrafts) labels.delete(draft.label);
    session.skipped = session.skipped.filter(label => !labels.has(label));
    return true;
  }

  function confirmDraftChapter(chapterId: string): void {
    if (!session?.pendingDraftCredit?.includes(chapterId)) return;
    clearDrafts(chapterId, () => true);
    session.pendingDraftCredit = session.pendingDraftCredit.filter(id => id !== chapterId);
    if (!session.visited.includes(chapterId)) session.visited.push(chapterId);
    session.completed++;
  }

  function monitorDraft(chapterId: string): void {
    if (draftMonitor) return;
    const abort = new AbortController();
    draftMonitor = abort;
    const signal = abort.signal;
    const observe = async () => {
      while (!signal.aborted && session?.reviewingDraftChapterId === chapterId) {
        const page = readChapterPage(doc);
        const drafts = session.savedDrafts?.filter(draft => draft.chapterId === chapterId && draft.cardIndex === page?.activeCardIndex) ?? [];
        if (page?.settled && page.currentChapterId === chapterId && page.courseKey === session.courseKey && drafts.some(draft => draft.jobId)) {
          const scan = await runtime.scan(signal).catch(() => undefined);
          if (signal.aborted) return;
          const live = readChapterPage(doc);
          if (scan?.cardReady && live?.frameKey === page.frameKey && live.currentChapterId === chapterId && live.courseKey === page.courseKey) {
            const finished = new Set(scan.finishedJobIds);
            if (clearDrafts(chapterId, draft => draft.cardIndex === page.activeCardIndex && finished.has(draft.jobId))) {
              if (drafts.every(draft => finished.has(draft.jobId))) {
                session.reviewingDraftChapterId = undefined;
                resumeCurrent = true;
              }
              await persist();
              if (!signal.aborted && !session.reviewingDraftChapterId) { stopDraftMonitor(); void evaluate().catch(failedToInitialize); return; }
            }
          }
        }
        await delay(1200, signal);
      }
    };
    void observe().catch(error => { if (!signal.aborted) failedToInitialize(error); });
  }

  function adoptManualChapter(page: ChapterPageSnapshot): void {
    if (!session || session.courseKey !== page.courseKey) return;
    session.anchorId = page.currentChapterId;
    const picked = manualPick === page.currentChapterId;
    if (!picked && (session.lastChapterId === undefined || session.lastChapterId === page.currentChapterId
      || session.expectedChapterId === page.currentChapterId)) return;
    manualPick = undefined;
    stopDraftMonitor();
    session.expectedChapterId = undefined;
    session.finished = false;
    session.reviewingDraftChapterId = session.savedDrafts?.some(draft => draft.chapterId === page.currentChapterId) ? page.currentChapterId : undefined;
    resumeCurrent = true;
  }

  async function runCard(current: Worker, title: string, work: CardWork): Promise<void> {
    const signal = current.abort.signal;
    const cardIndex = assertCurrent(current).activeCardIndex;
    for (const draft of session?.savedDrafts ?? []) {
      if (current.retryDraftChapterId === current.chapterId || draft.chapterId !== current.chapterId || draft.cardIndex !== cardIndex) continue;
      work.processed.add(draft.taskKey);
      if (draft.jobId) work.processedJobs.add(draft.jobId);
      work.incomplete = true;
    }
    let deadline = Date.now() + cardDiscoveryTimeout;
    let waitingMessage: string | undefined;
    const replacedQuizDocuments = new Map<string, string>();
    const markProcessed = (target: StudyTarget) => {
      work.processed.add(target.key);
      if (target.jobId) work.processedJobs.add(target.jobId);
      replacedQuizDocuments.delete(target.key);
      deadline = Date.now() + cardDiscoveryTimeout;
      waitingMessage = undefined;
    };
    while (true) {
      current.stage = 'scan';
      assertCurrent(current);
      const scan = await runtime.scan(signal);
      const page = assertCurrent(current);
      const chapter = page.chapters.find(value => value.id === current.chapterId);
      if (chapter?.completed) return;
      for (const unsupported of scan.unsupportedJobs ?? []) {
        if (work.processedJobs.has(unsupported.jobId)) continue;
        work.processedJobs.add(unsupported.jobId);
        work.incomplete = true;
        recordSkip(`${title}：${unsupported.title}（暂不支持${unsupported.reason}，已跳过）`);
      }
      const target = scan.cardReady ? scan.targets.find(value => (value.isTaskPoint || value.type === 'chapter-test')
        && !work.processed.has(value.key) && replacedQuizDocuments.get(value.key) !== value.documentKey) : undefined;
      if (!target) {
        const outstanding = scan.unmatchedJobIds.filter(id => !work.processedJobs.has(id));
        const missingInventory = scan.pendingJobIds === undefined && page.cards.length === 1
          && (chapter?.unfinishedCount ?? 0) > work.processed.size;
        if (scan.cardReady && !outstanding.length && !missingInventory && !replacedQuizDocuments.size) {
          work.inventoryEmpty = work.processed.size === 0 && scan.pendingJobIds?.length === 0;
          return;
        }
        const message = replacedQuizDocuments.size ? '等待章节测验的新页面加载。'
          : outstanding.length ? `等待当前卡片的 ${outstanding.length} 个任务点加载。` : '等待当前卡片的课程内容和任务点清单加载。';
        if (Date.now() >= deadline) {
          const failure = replacedQuizDocuments.size ? '章节测验的新页面尚未加载完成。'
            : outstanding.length ? `当前卡片仍有 ${outstanding.length} 个任务点未就绪。` : '当前卡片的内容或待完成任务点尚未加载。';
          throw new Attention(scan.warnings.length ? `${failure} ${scan.warnings.join(' ')}` : failure);
        }
        if (waitingMessage !== message) {
          emit({ phase: 'waiting', running: true, message, taskType: undefined });
          waitingMessage = message;
        }
        await delay(Math.min(250, Math.max(0, deadline - Date.now())), signal);
        continue;
      }

      const playerWarning = scan.warnings.find(message => /倍速|播放器/.test(message));
      current.stage = 'task';
      if (target.type === 'chapter-test') {
        emit({ phase: 'running', running: true, message: '正在等待章节测验题目就绪。', taskType: target.type });
        const outcome = await handleChapterTest(target, { runId: current.runId, signal, preferences: { ...preferences },
          startedByUser: session?.startedByUser === true, discoveryDeadline: deadline,
          async findReloadedQuiz(probeSignal) {
            assertCurrent(current);
            const live = await runtime.scan(probeSignal);
            assertCurrent(current);
            if (!live.cardReady) return undefined;
            const matches = live.targets.filter(task => task.type === 'chapter-test' && task.key === target.key && task.jobId === target.jobId);
            const replacement = matches.length === 1 ? matches[0] : undefined;
            if (replacement?.documentId && replacement.documentId !== target.documentId) return replacement;
          },
        });
        assertCurrent(current);
        if (outcome.frameChangedBeforeAnswer && Date.now() < deadline) {
          replacedQuizDocuments.set(target.key, target.documentKey);
          continue;
        }
        if (outcome.status === 'attention') {
          if (outcome.draftSaveUnconfirmed && await waitForDirectoryCompletion(current, draftConfirmationWait)) {
            markProcessed(target);
            emit({ message: '平台目录已确认本章节完成，继续后续章节。', taskType: target.type });
            continue;
          }
          throw new Attention(outcome.message || '当前章节测验需要手动处理。');
        }
        if (outcome.chapterIncomplete || outcome.status === 'skipped') {
          work.incomplete = true;
          const label = `${title}：${target.title || '章节测验'}`;
          const suffix = outcome.chapterIncomplete ? draftPendingSuffix : '（需手动完成）';
          const skipLabel = `${label.slice(0, 500 - suffix.length)}${suffix}`;
          recordSkip(skipLabel);
          if (outcome.chapterIncomplete && session) {
            const uncredited = session.pendingDraftCredit ??= [];
            if (!uncredited.includes(current.chapterId)) uncredited.push(current.chapterId);
            const drafts = session.savedDrafts ??= [];
            const previous = drafts.find(draft => draft.chapterId === current.chapterId && draft.cardIndex === cardIndex && draft.taskKey === target.key);
            if (previous) previous.label = skipLabel;
            else drafts.push({ chapterId: current.chapterId, cardIndex, jobId: target.jobId, taskKey: target.key, label: skipLabel });
            await persist();
            assertCurrent(current);
          }
          emit({ message: outcome.message, taskType: target.type });
        } else if (clearDrafts(current.chapterId, draft => draft.cardIndex === cardIndex && draft.taskKey === target.key)) {
          await persist();
          assertCurrent(current);
        }
        markProcessed(target);
        continue;
      }
      if (!isTaskTypeEnabled(target.type, preferences)) {
        work.incomplete = true;
        const label = `${title}：${target.title || '任务点'}（已在设置中关闭此类任务）`;
        recordSkip(label);
        emit({ message: `已跳过：${target.title || title}（已在设置中关闭此类任务）。`, taskType: target.type });
        markProcessed(target);
        continue;
      }
      emit({ phase: 'running', running: true,
        message: `正在学习：${target.title || title}${playerWarning ? `；${playerWarning}` : ''}`, taskType: target.type });
      let progressSequence = 0;
      let waitingForVerification = false;
      const taskPreferences = { ...preferences };
      const quiz = target.type === 'video' ? createVideoQuizSession(signal, resolveVideoQuiz, () => {
        try { assertCurrent(current); return taskPreferences.videoQuiz === 'answer'; } catch { return false; }
      }, command => runtime.replyVideoQuiz(target, command, signal), message => {
        emit({ phase: 'video-quiz', running: true, message });
      }) : undefined;
      videoQuiz = quiz;
      const outcome = await runtime.runTask(target, current.runId, taskPreferences, signal, progress => {
        if (progress.runId !== current.runId || progress.taskKey !== target.key || progress.documentKey !== target.documentKey) return;
        try { assertCurrent(current); } catch { return; }
        if (progress.phase === 'quiz-request' || progress.phase === 'quiz-cancel') { quiz?.receive(progress); return; }
        if (progress.sequence <= progressSequence) return;
        progressSequence = progress.sequence;
        emit({ phase: progress.phase === 'playing' ? 'running' : progress.phase, running: true, message: progress.message });
        if (progress.phase === 'verification') {
          waitingForVerification = true;
          notice(current.runId, 'verification', `${target.documentKey}:${target.key}:${progress.sequence}`, progress.message);
        } else if (waitingForVerification) {
          waitingForVerification = false;
          notice(current.runId, 'clear');
        }
      }).finally(() => {
        quiz?.dispose();
        if (videoQuiz === quiz) videoQuiz = undefined;
      });
      assertCurrent(current);
      if (waitingForVerification) notice(current.runId, 'clear');
      if (outcome.status !== 'acted') {
        // A new document can retry this task, while an absent frame cannot confirm it.
        const live = await runtime.scan(signal);
        assertCurrent(current);
        if (live.targets.some(value => value.key === target.key && value.documentKey !== target.documentKey)) continue;
        throw new Attention(outcome.message || '当前任务需要手动处理。');
      }
      if (outcome.chapterIncomplete) {
        work.incomplete = true;
        recordSkip(`${title}：${target.title || '音视频'}（${outcome.message}）`);
        emit({ message: outcome.message });
        notice(current.runId, 'failure', `${target.documentKey}:${target.key}:failed`, outcome.message);
      }
      markProcessed(target);
    }
  }

  function currentChapter(current: Worker) {
    return assertCurrent(current, false).chapters.find(value => value.id === current.chapterId);
  }

  async function waitForDirectoryCompletion(current: Worker, timeout: number): Promise<boolean> {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (currentChapter(current)?.completed) return true;
      await delay(Math.min(250, Math.max(0, deadline - Date.now())), current.abort.signal);
    }
    return Boolean(currentChapter(current)?.completed);
  }

  async function refreshDirectory(current: Worker, incomplete: boolean): Promise<{ updated: boolean; error?: string }> {
    current.stage = 'confirming';
    const before = currentChapter(current);
    if (before?.completed) return { updated: true };
    emit({ phase: 'confirming', running: true, message: '等待平台目录绿勾确认章节完成。', taskType: undefined });
    const rowBefore = doc.getElementById(`cur${current.chapterId}`);
    const deadline = Date.now() + directoryRefreshWait;
    let error: string | undefined;
    try {
      const refreshed = await runtime.page({ action: 'refresh', runId: current.runId }, current.abort.signal);
      if (!refreshed.ok) error = refreshed.error || '无法请求平台刷新目录。';
    } catch (reason) {
      assertCurrent(current, false);
      error = reason instanceof Error ? reason.message : '无法请求平台刷新目录。';
    }
    let updated = false;
    while (true) {
      const chapter = currentChapter(current);
      const row = doc.getElementById(`cur${current.chapterId}`);
      updated ||= Boolean(chapter && row && (row !== rowBefore || chapter.unfinishedCount !== before?.unfinishedCount));
      if (chapter?.completed) return { updated: true };
      if (incomplete || Date.now() >= deadline) return { updated, error };
      await delay(Math.min(200, Math.max(0, deadline - Date.now())), current.abort.signal);
    }
  }

  async function runChapter(current: Worker): Promise<void> {
    const page = await waitForPage(current, () => true);
    current.chapterId = page.currentChapterId;
    current.frameKey = page.frameKey;
    const chapter = page.chapters.find(value => value.id === current.chapterId);
    emit({ chapterTitle: page.chapterTitle, phase: 'waiting', running: true, message: '正在读取章节卡片。', taskType: undefined });
    if (chapter?.completed) return;
    if (page.cardCount !== page.cards.length) throw new Attention('章节卡片目录尚未完整加载，请等待或刷新页面后继续。');
    const cards = page.cards.map(card => ({
      index: card.index,
      work: { processed: new Set<string>(), processedJobs: new Set<string>(), incomplete: false, inventoryEmpty: false },
    }));
    async function runCards(): Promise<void> {
      for (const card of cards) {
        if (currentChapter(current)?.completed) return;
        await selectCard(current, card.index);
        await runCard(current, page.chapterTitle, card.work);
      }
    }
    const incomplete = () => cards.some(card => card.work.incomplete);
    const noPendingTasks = () => currentChapter(current)?.unfinishedCount === 0 && cards.every(card => card.work.inventoryEmpty);
    await runCards();
    const first = noPendingTasks() ? { updated: true } : await refreshDirectory(current, incomplete());
    if (!currentChapter(current)?.completed && !incomplete() && !noPendingTasks()) {
      emit({ phase: 'waiting', running: true, message: '正在复核当前章节是否还有待处理的任务点。', taskType: undefined });
      await runCards();
      const second = noPendingTasks() ? { updated: true } : await refreshDirectory(current, incomplete());
      const verified = currentChapter(current);
      if (!verified?.completed && !incomplete() && !noPendingTasks()) {
        if (!first.updated && !second.updated) {
          throw new Attention(second.error || first.error || '平台目录刷新尚未确认，请检查网络后继续学习。');
        }
        if (verified?.unfinishedCount) {
          throw new Attention(`平台目录仍显示本章节有 ${verified.unfinishedCount} 个待完成任务点，请检查原页面后继续。`);
        }
        throw new Attention('平台已刷新目录，仍未确认本章节完成，请检查原页面后继续。');
      }
    }
    if (!session) throw interrupted();
    if (currentChapter(current)?.completed) confirmDraftChapter(current.chapterId);
    if (!session.visited.includes(current.chapterId)) {
      session.visited.push(current.chapterId);
      if (currentChapter(current)?.completed) session.completed += 1;
    }
    await persist();
  }

  async function finish(current: Worker): Promise<void> {
    assertCurrent(current, false);
    if (!session) throw interrupted();
    session.finished = true;
    session.paused = false;
    session.expectedChapterId = undefined;
    await persist();
    assertCurrent(current, false);
    emit({ phase: 'complete', running: false, taskType: undefined,
      message: session.skipped.length ? '本轮学习已结束，跳过的任务仍需手动处理。' : '本轮学习已结束，已完成章节均以平台绿勾确认。' });
  }

  async function drive(current: Worker, initial: ChapterPageSnapshot, isNew: boolean, takeCurrent: boolean): Promise<void> {
    try {
      await runtime.configure({ ...preferences });
      assertCurrent(current, false);
      let page = initial;
      let selected: string | undefined;
      if (session?.expectedChapterId && session.expectedChapterId !== page.currentChapterId) selected = session.expectedChapterId;
      else if (takeCurrent || !isNew) {
        // A reload, resume or manual chapter pick always starts at the open chapter.
        const chapter = page.chapters.find(value => value.id === page.currentChapterId);
        selected = chapter?.completed ? nextChapter(page, page.currentChapterId) : page.currentChapterId;
      } else selected = nextChapter(page);
      while (selected) {
        assertCurrent(current, false);
        if (page.chapters.findIndex(chapter => chapter.id === selected) < rangeStart(page)) {
          throw new Attention('当前章节位于本轮学习起点之前，已暂停。请返回范围内章节，或更改学习起点后重新开始。');
        }
        if (page.currentChapterId !== selected) page = await navigate(current, selected);
        else if (session?.expectedChapterId) { session.expectedChapterId = undefined; await persist(); }
        current.chapterId = selected;
        current.frameKey = page.frameKey;
        current.stage = 'loading';
        await runChapter(current);
        page = assertCurrent(current, false);
        if (preferences.advanceMode === 'pause-after-chapter') {
          if (session) { session.paused = true; session.expectedChapterId = undefined; await persist(); }
          emit({ phase: 'paused', running: false, taskType: undefined,
            message: '当前章节已处理完成；请手动切换章节或点击「继续学习」进入下一未完成章节。' });
          return;
        }
        selected = nextChapter(page, current.chapterId);
      }
      await finish(current);
    } catch (error) {
      if (worker !== current || current.abort.signal.aborted || disposed || pageHidden) return;
      if (error instanceof Error && error.name === 'AbortError') {
        worker = undefined;
        resumeCurrent = true;
        void evaluate();
        return;
      }
      runtime.cancel(current.runId);
      current.abort.abort();
      if (session) { session.paused = true; session.expectedChapterId = undefined; void persist().catch(() => {}); }
      emit({ phase: 'paused', running: false, taskType: undefined,
        message: error instanceof Error ? error.message : '章节学习遇到错误，已暂停。' });
      notice(current.runId, 'failure', `paused:${current.chapterId}`, state.message);
    } finally {
      if (worker === current) worker = undefined;
    }
  }

  async function evaluate(): Promise<void> {
    const revision = ++evaluation;
    if (disposed || pageHidden || !initialized || worker) return;
    if (!isEnabled()) { emit({ phase: 'disabled', running: false, message: '章节学习已关闭。', taskType: undefined }); return; }
    const page = readChapterPage(doc);
    if (!page) {
      const legacy = isLegacyChapterStudyPage(doc);
      emit({ phase: 'unsupported', running: false,
        message: legacy ? '检测到旧版学习通章节页，请先点击页面上的「体验新版」切换后再开启章节学习。' : '请打开课程章节详情页，等待目录加载。',
        taskType: undefined });
      return;
    }
    if (!page.settled) { emit({ phase: 'waiting', running: false, message: '等待章节页面切换完成。' }); return; }
    emit({ chapterTitle: page.chapterTitle });
    let isNew = false;
    const resumingReload = pendingReload;
    if (!session || session.courseKey !== page.courseKey || freshStart) {
      stopDraftMonitor();
      const restored = freshStart ? undefined : await runtime.readSession(page.courseKey);
      if (disposed || pageHidden || revision !== evaluation || worker || !isEnabled()) return;
      pendingReload = false;
      session = restored?.courseKey === page.courseKey
        ? { ...restored, visited: [...restored.visited], skipped: [...restored.skipped], savedDrafts: restored.savedDrafts?.slice() }
        : newSession(page);
      session.startMode ??= preferences.startMode;
      session.pendingDraftCredit ??= [...new Set(session.savedDrafts?.map(draft => draft.chapterId))];
      isNew = !restored;
      freshStart = false;
      if (restored && resumingReload && (!restored.paused || restored.finished)) {
        // A reload keeps this round and continues from the chapter that is open now.
        resumeCurrent = true;
        session.paused = false;
        session.finished = false;
        locallyPaused = false;
      }
    }
    pendingReload = false;
    const previousReview = session.reviewingDraftChapterId;
    adoptManualChapter(page);
    const changedChapter = session.lastChapterId !== page.currentChapterId;
    session.lastChapterId = page.currentChapterId;
    if (userStartRequested) {
      session.startedByUser = true; userStartRequested = false;
      retryDraftChapterId = session.reviewingDraftChapterId === page.currentChapterId ? page.currentChapterId : undefined;
    }
    if (explicitResume) {
      session.paused = false; session.finished = false; locallyPaused = false; explicitResume = false;
      session.reviewingDraftChapterId = undefined; session.expectedChapterId = undefined;
      stopDraftMonitor();
    }
    const completedDrafts = page.chapters.filter(chapter => chapter.completed && session?.pendingDraftCredit?.includes(chapter.id));
    for (const chapter of completedDrafts) confirmDraftChapter(chapter.id);
    if (session.reviewingDraftChapterId === page.currentChapterId && page.chapters.some(chapter => chapter.id === page.currentChapterId && chapter.completed)) {
      session.reviewingDraftChapterId = undefined;
      stopDraftMonitor();
      resumeCurrent = true;
    }
    if (locallyPaused) session.paused = true;
    if (!session.paused && session.reviewingDraftChapterId === page.currentChapterId) {
      if (changedChapter || previousReview !== session.reviewingDraftChapterId || completedDrafts.length) await persist();
      if (disposed || pageHidden || revision !== evaluation || !isEnabled()) return;
      emit({ phase: 'draft-review', running: false, taskType: 'chapter-test', message: '正在查看已暂存的测验。可手动补答，或点击「继续学习」按当前设置重试。' });
      monitorDraft(page.currentChapterId);
      return;
    }
    if (session.paused || session.finished) {
      if (changedChapter || previousReview !== session.reviewingDraftChapterId || completedDrafts.length) void persist().catch(failedToInitialize);
      if (session.paused) emit({ phase: 'paused', running: false, message: '章节学习已暂停，点击继续可恢复。', taskType: undefined });
      else emit({ phase: 'complete', running: false, message: '本轮学习已结束。', taskType: undefined });
      return;
    }
    session.runId = crypto.randomUUID();
    await persist();
    if (disposed || pageHidden || revision !== evaluation || worker || !isEnabled()) return;
    const latest = readChapterPage(doc);
    if (!latest || latest.courseKey !== page.courseKey || latest.currentChapterId !== page.currentChapterId || latest.frameKey !== page.frameKey) {
      resumeCurrent = true;
      void evaluate();
      return;
    }
    const current: Worker = { abort: new AbortController(), runId: session.runId, chapterId: latest.currentChapterId, frameKey: latest.frameKey, stage: 'loading', retryDraftChapterId };
    retryDraftChapterId = undefined;
    worker = current;
    const takeCurrent = resumeCurrent;
    resumeCurrent = false;
    emit({ phase: 'waiting', running: true, message: '正在准备章节学习。', taskType: undefined });
    void drive(current, latest, isNew, takeCurrent);
  }

  function domChanged(): void {
    if (disposed || pageHidden) return;
    const page = readChapterPage(doc);
    if (worker && !page) {
      cancelWorker();
      resumeCurrent = true;
    }
    if (worker && page) {
      const manualChapter = page.currentChapterId !== worker.chapterId
        && !(worker.stage === 'navigation' && page.currentChapterId === worker.expectedChapterId);
      const replacedCard = ['scan', 'task'].includes(worker.stage) && page.frameKey !== worker.frameKey;
      if (manualChapter || replacedCard || manualPick === page.currentChapterId || page.courseKey !== session?.courseKey) {
        cancelWorker();
        if (session) { session.expectedChapterId = undefined; session.finished = false; void persist().catch(() => {}); }
        resumeCurrent = true;
      }
    }
    if (!worker) void evaluate().catch(failedToInitialize);
  }

  function failedToInitialize(error: unknown): void {
    evaluation += 1;
    cancelWorker();
    stopDraftMonitor();
    locallyPaused = true;
    if (session) { session.paused = true; session.expectedChapterId = undefined; void persist().catch(() => {}); }
    emit({ phase: 'error', running: false, message: error instanceof Error ? error.message : '无法读取章节学习设置。', taskType: undefined });
  }

  const onChapterClick = (event: MouseEvent) => {
    if (!event.isTrusted) return;
    const target = event.target as Element | null;
    const row = target?.closest?.('#coursetree .posCatalog_select');
    if (!row || row.matches('[disabled],.locked,.lock')) return;
    const id = row.id.slice(3);
    if (session?.savedDrafts?.some(draft => draft.chapterId === id)) {
      manualPick = id;
      if (readChapterPage(doc)?.currentChapterId === id) domChanged();
    } else manualPick = undefined;
  };
  doc.addEventListener('click', onChapterClick, true);
  const unobserve = observeChapterPage(doc, domChanged);
  const unsubscribePreferences = runtime.subscribePreferences(next => {
    preferenceRevision += 1;
    preferences = normalizeStudyPreferences(next);
    emit({});
    if (isEnabled()) void runtime.configure({ ...preferences }).catch(failedToInitialize);
  });
  const preferenceStart = preferenceRevision;
  void runtime.readPreferences().then(next => {
    if (disposed) return;
    if (preferenceRevision === preferenceStart) preferences = normalizeStudyPreferences(next);
    initialized = true;
    emit({});
    return evaluate();
  }).catch(failedToInitialize);

  const pagehide = () => { pageHidden = true; evaluation += 1; cancelWorker(); stopDraftMonitor(); clearNotice(); };
  const pageshow = (event: PageTransitionEvent) => {
    const restoring = pageHidden || event.persisted;
    pageHidden = false;
    if (restoring && session) resumeCurrent = true;
    void evaluate().catch(failedToInitialize);
  };
  doc.defaultView?.addEventListener('pagehide', pagehide);
  doc.defaultView?.addEventListener('pageshow', pageshow);

  return {
    getState,
    subscribe(listener) { listeners.add(listener); listener(getState()); return () => { listeners.delete(listener); }; },
    start() {
      if (disposed || !isEnabled()) return;
      userStartRequested = true;
      clearNotice();
      if (session && !session.reviewingDraftChapterId && (session.finished || session.startMode !== preferences.startMode)) freshStart = true;
      if (session?.reviewingDraftChapterId) session.startMode = preferences.startMode;
      locallyPaused = false;
      explicitResume = true;
      resumeCurrent = Boolean(session && !freshStart);
      cancelWorker();
      void evaluate().catch(failedToInitialize);
    },
    stop() {
      evaluation += 1;
      locallyPaused = true;
      cancelWorker();
      stopDraftMonitor();
      if (session) { session.paused = true; session.finished = false; session.expectedChapterId = undefined; void persist().catch(failedToInitialize); }
      clearNotice();
      explicitResume = false;
      emit({ phase: isEnabled() ? 'paused' : 'disabled', running: false, message: '章节学习已暂停。', taskType: undefined });
    },
    settingsChanged() {
      const next = isEnabled();
      evaluation += 1;
      if (!next) { cancelWorker(); stopDraftMonitor(); clearNotice(); emit({ phase: 'disabled', running: false, message: '章节学习已关闭。', taskType: undefined }); }
      else {
        if (!enabled && session && !locallyPaused && !session.paused && !session.reviewingDraftChapterId) {
          if (session.finished || session.startMode !== preferences.startMode) freshStart = true;
          else resumeCurrent = true;
        }
        void evaluate().catch(failedToInitialize);
      }
      enabled = next;
    },
    answerSettingsChanged() { videoQuiz?.invalidate(); },
    async updatePreferences(next) {
      const normalized = normalizeStudyPreferences(next);
      await runtime.writePreferences(normalized);
      if (disposed) return;
      preferenceRevision += 1;
      preferences = normalized;
      emit({});
      if (isEnabled()) await runtime.configure({ ...preferences });
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      evaluation += 1;
      cancelWorker();
      stopDraftMonitor();
      clearNotice();
      unobserve();
      doc.removeEventListener('click', onChapterClick, true);
      unsubscribePreferences();
      doc.defaultView?.removeEventListener('pagehide', pagehide);
      doc.defaultView?.removeEventListener('pageshow', pageshow);
      listeners.clear();
    },
  };
}
