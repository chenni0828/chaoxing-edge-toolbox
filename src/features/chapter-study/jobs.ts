/**
 * 章节详情页的任务动作：媒体播放、PDF 滚动、课件翻页、书籍与链接阅读。
 * 只依赖平台公开的 DOM 结构与播放器接口，无法继续时保留人工处理。
 */
import { isStudyTaskPassed, type DiscoveredStudyTask, type StudyPageWindow } from './discovery';
import { StudyMediaSettings } from './media-settings';
import { findPdfReaderFrame, isPdfCoursewareWindow, scrollPdfReaderToBottom } from './pdf-reader';
import { StudyTaskScope } from './task-scope';
import type { StudyPlaybackPhase, StudyPreferences, StudyTaskOutcome } from './types';
import { watchVideoQuiz, type VideoQuizResolver } from './video-quiz';

const attention = (message: string): StudyTaskOutcome => ({ status: 'attention', message });
const acted = (message: string): StudyTaskOutcome => ({ status: 'acted', message });
type ReportProgress = (phase: StudyPlaybackPhase, message: string) => void;
export interface StudyMediaControl { updateMediaPreferences?: (preferences: StudyPreferences) => Promise<void> }

/**
 * 按 URL 定位学习顶层页面（而不是按 frame 嵌套），人脸检查统一在该文档上执行，
 * 因此视频自身 frame 内的遮罩节点不会被误判。
 */
function resolveStudyTop(win: Window): Window {
  let current: Window = win;
  for (let depth = 0; depth < 10; depth += 1) {
    try {
      if (current.location.href.includes('/mycourse/studentstudy')) return current;
      if (current.parent === current) break;
      current = current.parent;
    } catch { break; }
  }
  try { return win.top ?? win; } catch { return win; }
}

function studyTopDocument(win: Window): Document | undefined {
  try { return resolveStudyTop(win).document; } catch { return undefined; }
}

function isVisible(element: Element): boolean {
  if (!element.isConnected) return false;
  const win = element.ownerDocument.defaultView;
  for (let node: Element | null = element; node; node = node.parentElement) {
    if (node.hasAttribute('hidden') || node.getAttribute('aria-hidden') === 'true') return false;
    const style = win?.getComputedStyle(node);
    if (style?.display === 'none' || style?.visibility === 'hidden' || style?.visibility === 'collapse') return false;
  }
  return true;
}

/** Ignore cached QR codes inside hidden verification dialogs. */
function hasFaceRecognition(win: Window): boolean {
  const doc = studyTopDocument(win);
  if (!doc) return false;
  return Array.from(doc.querySelectorAll('#fcqrimg')).some(image => Boolean(image.getAttribute('src')) && isVisible(image));
}

function hasNewFaceRecognition(win: Window): boolean {
  const doc = studyTopDocument(win);
  if (!doc) return false;
  return Array.from(doc.querySelectorAll<HTMLElement>('.chapterVideoFaceMaskDiv'))
    .some(isVisible);
}

const mediaNetworkErrors = ['网络错误导致视频下载中途失败', '网络的问题无法加载'];
const STALL_TIMEOUT_MS = 25_000;
const AUDIO_CONFIRM_TIMEOUT_MS = 12_000;

/** 识别平台“禁止拖动进度条”提示，高倍速时主动限速以防进度被服务端重置。 */
function hasVideoSeekRestriction(doc: Document): boolean {
  const tip = doc.querySelector('.toolTipBox1');
  const text = tip?.textContent ?? '';
  return /未完成任务点前无法拖动|无法拖动或定位进度|禁止拖动/.test(text);
}

/** 忽略播放器保留在隐藏弹窗里的旧错误文案。 */
function mediaLoadError(doc: Document): string {
  for (const dialog of doc.querySelectorAll<HTMLElement>('.vjs-modal-dialog-content')) {
    if (dialog.closest('[hidden], [aria-hidden="true"], .vjs-hidden')) continue;
    let hidden = false;
    for (let element: HTMLElement | null = dialog; element; element = element.parentElement) {
      if (element.style.display === 'none' || element.style.visibility === 'hidden') hidden = true;
    }
    const text = dialog.textContent ?? '';
    const reason = [...mediaNetworkErrors, '视频文件损坏', '视频因格式不支持', '视频运行失败']
      .find(message => text.includes(message));
    if (!hidden && reason) return reason;
  }
  return '';
}

/** Prefer the player's own element over hidden preloads or auxiliary audio nodes. */
export function findStudyMedia(doc: Document): HTMLMediaElement | null {
  return doc.querySelector<HTMLMediaElement>('#video video, #audio audio, video.vjs-tech, audio.vjs-tech')
    ?? doc.querySelector<HTMLMediaElement>('video,audio');
}

/** 运行期间保持平台控制栏可见。 */
function fixedVideoProgress(doc: Document): HTMLElement | null {
  const bar = doc.querySelector<HTMLElement>('.vjs-control-bar');
  if (bar) bar.style.opacity = '1';
  return bar;
}

/** 每 200ms 轮询一次媒体元素，最长等待 3 分钟。 */
async function waitForStudyMedia(scope: StudyTaskScope, doc: Document): Promise<HTMLMediaElement | undefined> {
  const deadline = Date.now() + 3 * 60 * 1000;
  while (Date.now() < deadline) {
    const media = findStudyMedia(doc);
    if (media) return media;
    await scope.wait(200);
  }
  return undefined;
}

interface MediaFailure { message: string; transient?: boolean }
type MediaPlayResult = { ok: true } | ({ ok: false; blocked?: boolean } & MediaFailure);

function mediaFailure(media: HTMLMediaElement, dialog = ''): MediaFailure | undefined {
  switch (media.error?.code) {
    case 2: return { message: '网络错误导致视频加载失败', transient: true };
    case 3: return { message: '视频解码失败' };
    case 4: return { message: '视频格式或来源不受支持' };
  }
  if (dialog) return { message: dialog, transient: mediaNetworkErrors.includes(dialog) };
}

/** 播放被浏览器拦截时，把拒绝原因转成可操作提示。 */
async function playWithAutoplayResult(media: HTMLMediaElement): Promise<MediaPlayResult> {
  try {
    await media.play();
    return { ok: true };
  } catch (error) {
    const text = String(error);
    // 浏览器自动播放的提示文案因语言而异，额外用 error name 兜底。
    if (text.includes("failed because the user didn't interact with the document first") || text.includes('NotAllowedError')) {
      return { ok: false, blocked: true, message: '播放音视频失败：浏览器要求先与页面交互。请先点击一次页面上的任意位置（或播放按钮），再点击“继续学习”，后续无需重复点击。' };
    }
    const native = mediaFailure(media);
    if (native) return { ok: false, ...native };
    if (text.includes('AbortError') && media.networkState === media.NETWORK_LOADING) {
      return { ok: false, message: '视频仍在加载，播放请求中断', transient: true };
    }
    if (text.includes('NotSupportedError') || text.includes('The element has no supported sources')) {
      return { ok: false, message: '视频格式或来源不受支持' };
    }
    return { ok: false, message: '播放器未能开始播放' };
  }
}

/**
 * 音视频任务：等待媒体、应用倍速与静音、监听暂停与结束。
 * 任务 scope 负责取消与计时器清理，文档卸载时也能安全退出。
 */
async function runMedia(entry: DiscoveredStudyTask, scope: StudyTaskScope, preferences: () => StudyPreferences, report: ReportProgress, control?: StudyMediaControl, resolveQuiz?: VideoQuizResolver): Promise<StudyTaskOutcome> {
  const doc = entry.owner.document;
  const media = await waitForStudyMedia(scope, doc);
  if (!media) return attention('3 分钟内没有找到可播放的音视频，请刷新或手动处理。');
  if (!doc.querySelector('#video,#audio')) return attention('视频检测不到，请尝试刷新或者手动切换下一章。');
  const activeMedia = media;
  const isVideo = activeMedia.tagName === 'VIDEO';
  const shouldWaitForPass = isVideo || (entry.task.isTaskPoint && Boolean(entry.task.jobId));
  const originalAutoplay = activeMedia.autoplay;
  const mediaSettings = new StudyMediaSettings(activeMedia, scope, preferences(), {
    maxSafeRate: isVideo && hasVideoSeekRestriction(doc) ? 2 : undefined,
  });
  const bar = doc.querySelector<HTMLElement>('.vjs-control-bar');
  const previousOpacity = bar?.style.opacity;
  // 单个视频的弹题策略在开始时就固定，修改从下一个视频生效。
  const quizPolicy = preferences().videoQuiz;

  return new Promise<StudyTaskOutcome>((resolve, reject) => {
    let settled = false;
    let cleaned = false;
    let recovering = false;
    let resumePending = false;
    let recoveryFailure: MediaFailure | undefined;
    let playbackGeneration = 0;
    let ignoredDialog = '';
    let cancelRecoveryWait: (() => void) | undefined;
    let faceWait: Promise<boolean> | undefined;
    let quiz: ReturnType<typeof watchVideoQuiz> | undefined;
    let quizWasShown = false;
    let quizBlocked = false;
    let resumeAfterQuiz = false;
    let completionDeadline: number | undefined;
    let stallCheck: { time: number; at: number } | undefined;
    let lastProgress: { phase: StudyPlaybackPhase; message: string } | undefined;
    const timers: { reload?: number; start?: number; skip?: number; completion?: number } = {};
    const hasFace = () => hasFaceRecognition(entry.owner) || hasNewFaceRecognition(entry.owner);
    const progress: ReportProgress = (phase, message) => {
      if (settled || scope.signal.aborted || (lastProgress?.phase === phase && lastProgress.message === message)) return;
      scope.check();
      lastProgress = { phase, message };
      report(phase, message);
    };
    const onPlaying = (event?: Event) => {
      if (settled || scope.signal.aborted) return;
      if (quizBlocked || quiz?.isBlocking()) {
        if (!activeMedia.paused && !activeMedia.ended) activeMedia.pause();
        return;
      }
      if (event) {
        clearPendingSkip();
        stallCheck = Number.isFinite(activeMedia.currentTime) ? { time: activeMedia.currentTime, at: Date.now() } : undefined;
      }
      if (!hasFace() && !recovering) progress('playing', `音视频正在播放（${mediaSettings.describeRate()}）。`);
    };
    const onRateChange = () => {
      mediaSettings.observeRate();
      if (settled || scope.signal.aborted || activeMedia.ended) return;
      if (!activeMedia.paused) onPlaying();
      else if (lastProgress?.phase === 'manual-play' && !recovering && !hasFace() && !quiz?.isBlocking()) {
        progress('manual-play', `音视频已暂停（${mediaSettings.describeRate()}），请手动播放。`);
      }
    };
    if (control) control.updateMediaPreferences = async next => {
      await mediaSettings.update(next);
      onRateChange();
    };

    function cleanup(): void {
      if (cleaned) return;
      cleaned = true;
      playbackGeneration += 1;
      if (timers.reload !== undefined) entry.owner.clearInterval(timers.reload);
      if (timers.start !== undefined) entry.owner.clearTimeout(timers.start);
      clearPendingSkip();
      if (timers.completion !== undefined) entry.owner.clearTimeout(timers.completion);
      quiz?.dispose();
      cancelRecoveryWait?.();
      activeMedia.removeEventListener('pause', playFunction);
      activeMedia.removeEventListener('ended', onEnded);
      activeMedia.removeEventListener('error', onError);
      activeMedia.removeEventListener('playing', onPlaying);
      activeMedia.removeEventListener('ratechange', onRateChange);
      if (control) delete control.updateMediaPreferences;
      scope.signal.removeEventListener('abort', cancelled);
      activeMedia.autoplay = originalAutoplay;
      // Remove the pause listener before pausing so cleanup cannot schedule a new play.
      if (!activeMedia.ended) {
        try { activeMedia.pause(); } catch { /* The document may already be unloading. */ }
      }
      if (bar && bar.style.opacity === '1') bar.style.opacity = previousOpacity ?? '';
      mediaSettings.restore();
    }

    function finish(outcome: StudyTaskOutcome): void {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(outcome);
    }

    function cancelled(): void {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new DOMException('音视频播放已取消。', 'AbortError'));
    }

    function ownsMedia(): boolean {
      if (settled || !activeMedia.isConnected || findStudyMedia(doc) !== activeMedia) return false;
      try { scope.check(); return true; } catch { return false; }
    }

    function finishPassedMedia(): boolean {
      if (!shouldWaitForPass || !activeMedia.ended || !isStudyTaskPassed(entry)) return false;
      finish(acted(isVideo ? '视频播放结束，平台已确认任务点完成。' : '音频播放结束，平台已确认任务点完成。'));
      return true;
    }

    function checkMediaEnd(): void {
      timers.completion = undefined;
      if (!ownsMedia() || !activeMedia.ended) {
        completionDeadline = undefined;
        return;
      }
      if (finishPassedMedia()) return;
      if (quizBlocked || quiz?.isBlocking()) completionDeadline = undefined;
      else {
        const timeoutMs = isVideo ? 30_000 : AUDIO_CONFIRM_TIMEOUT_MS;
        completionDeadline ??= Date.now() + timeoutMs;
        progress('confirming', isVideo ? '视频播放结束，等待平台确认任务点完成。' : '音频播放结束，等待平台确认任务点完成。');
        if (Date.now() >= completionDeadline) {
          if (isVideo) {
            finish(attention('视频已播放结束，平台仍未确认任务点完成，请检查播放器后继续。'));
          } else {
            finish(acted('音频播放结束，等待目录绿勾确认。'));
          }
          return;
        }
      }
      if (!settled) timers.completion = entry.owner.setTimeout(checkMediaEnd, 250);
    }

    function onEnded(): void {
      stallCheck = undefined;
      if (!shouldWaitForPass) {
        if (!recovering) finish(acted('音视频播放结束，等待目录绿勾确认。'));
        return;
      }
      if (timers.completion === undefined) checkMediaEnd();
    }

    function flushQuizResume(): void {
      if (!resumeAfterQuiz || settled || scope.signal.aborted || recovering || resumePending || quizBlocked || quiz?.isBlocking()) return;
      resumeAfterQuiz = false;
      if (activeMedia.ended) onEnded();
      else if (!preferences().autoResume) {
        if (!activeMedia.paused) activeMedia.pause();
        progress('manual-play', '视频题已结束，自动续播已关闭，请手动播放。');
      } else if (!activeMedia.paused) onPlaying();
      else void playFunction();
    }

    function onQuizState(blocked: boolean, message: string): void {
      if (settled || scope.signal.aborted) return;
      if (blocked && !quizBlocked) {
        quizWasShown = true;
        resumeAfterQuiz = false;
        playbackGeneration += 1;
        cancelRecoveryWait?.();
        clearPendingSkip();
      }
      quizBlocked = blocked;
      if (activeMedia.ended) {
        onEnded();
        if (settled) return;
      }
      if (blocked) {
        if (!activeMedia.paused && !activeMedia.ended) activeMedia.pause();
        if (!hasFace()) progress('video-quiz', message);
      } else if (!activeMedia.ended) {
        resumeAfterQuiz = true;
        flushQuizResume();
      }
    }

    function clearPendingSkip(): void {
      if (timers.skip === undefined) return;
      entry.owner.clearTimeout(timers.skip);
      timers.skip = undefined;
    }

    function skipFailedMedia(failure: MediaFailure): void {
      if (timers.skip !== undefined || settled) return;
      timers.skip = entry.owner.setTimeout(() => {
        timers.skip = undefined;
        if (activeMedia.ended || quizBlocked || quiz?.isBlocking()) return;
        if (!ownsMedia()) { cancelled(); return; }
        finish({ status: 'acted', chapterIncomplete: true, message: `${failure.message}，已跳过并继续。该任务点仍需手动处理。` });
      }, 3000);
    }

    /** 清除原生错误并等待元数据，之后才能恢复位置；保留播放器及其进度上报插件。 */
    function reloadMedia(position: number): Promise<MediaFailure | undefined> {
      scope.check();
      return new Promise(resolveReload => {
        let finished = false;
        const complete = (failure?: MediaFailure): void => {
          if (finished) return;
          finished = true;
          mediaSettings.setReloading(false);
          entry.owner.clearTimeout(timeout);
          activeMedia.removeEventListener('loadedmetadata', onReady);
          activeMedia.removeEventListener('error', onFailure);
          cancelRecoveryWait = undefined;
          resolveReload(failure);
        };
        const onFailure = (): void => complete(mediaFailure(activeMedia) ?? { message: '播放器重新加载失败' });
        const onReady = (): void => {
          try {
            scope.check();
            if (!ownsMedia()) { onFailure(); return; }
            const duration = activeMedia.duration;
            activeMedia.currentTime = Number.isFinite(duration) && duration > 0 ? Math.min(position, duration) : position;
            complete();
          } catch { complete({ message: '播放器未能恢复原播放位置' }); }
        };
        const timeout = entry.owner.setTimeout(() => complete({ message: '播放器重新加载超时', transient: true }), 15000);
        cancelRecoveryWait = onFailure;
        activeMedia.addEventListener('loadedmetadata', onReady);
        activeMedia.addEventListener('error', onFailure);
        try {
          // Video.js 另存一份错误状态；只清理当前媒体所属的现有播放器。
          type ExistingPlayer = { el?: () => Element; error?: (value: null) => void };
          const playerWindow = entry.owner as Window & { videojs?: { getPlayers?: () => Record<string, ExistingPlayer | undefined> } };
          const players = playerWindow.videojs?.getPlayers?.() ?? {};
          for (const player of Object.values(players)) {
            if (player?.el?.()?.contains(activeMedia)) player.error?.(null);
          }
          // 禁止 load() 自身的 autoplay，保证关闭续播时仍然停在原位置。
          activeMedia.autoplay = false;
          mediaSettings.setReloading(true);
          activeMedia.load();
        } catch { onFailure(); }
      });
    }

    /** play() can stay pending while the restored position is still buffering. */
    function playRecoveredMedia(): Promise<MediaPlayResult> {
      return new Promise(resolvePlayback => {
        function complete(result: MediaPlayResult): void {
          if (cancelRecoveryWait !== cancel) return;
          entry.owner.clearTimeout(timeout);
          cancelRecoveryWait = undefined;
          resolvePlayback(result);
        }
        function cancel(): void { complete({ ok: false, message: '视频恢复播放已中断' }); }
        const timeout = entry.owner.setTimeout(() => {
          complete({ ok: false, message: '等待视频重新加载并开始播放超时', transient: true });
          if (ownsMedia() && !activeMedia.paused) activeMedia.pause();
        }, 15000);
        cancelRecoveryWait = cancel;
        void playWithAutoplayResult(activeMedia).then(complete);
      });
    }

    async function waitForFace(): Promise<boolean> {
      if (faceWait) return faceWait;
      if (!hasFace()) return false;
      faceWait = (async () => {
        progress('verification', '请在课程页面完成人脸验证，当前学习任务正在等待。');
        while (hasFace()) await scope.wait(300);
        scope.check();
        return true;
      })();
      try { return await faceWait; } finally { faceWait = undefined; }
    }

    async function recoverMedia(initialFailure: MediaFailure = { message: '播放器未能开始播放' }): Promise<void> {
      if (settled || scope.signal.aborted || activeMedia.ended || timers.skip !== undefined || quizBlocked || quiz?.isBlocking()) return;
      if (recovering) {
        recoveryFailure = initialFailure;
        cancelRecoveryWait?.();
        return;
      }
      recovering = true;
      stallCheck = undefined;
      const generation = ++playbackGeneration;
      const interrupted = () => settled || scope.signal.aborted || generation !== playbackGeneration
        || activeMedia.ended || quizBlocked || quiz?.isBlocking();
      if (timers.start !== undefined) entry.owner.clearTimeout(timers.start);
      const position = Number.isFinite(activeMedia.currentTime) ? Math.max(0, activeMedia.currentTime) : 0;
      let failure = initialFailure;
      let triedAtOne = false;
      try {
        for (;;) {
          scope.check();
          if (interrupted()) return;
          if (!ownsMedia()) { cancelled(); return; }
          const rate = mediaSettings.recoveryRate(failure.transient === true && !triedAtOne);
          if (rate === undefined) { skipFailedMedia(failure); return; }
          triedAtOne ||= rate === 1;
          await waitForFace();
          if (interrupted()) return;
          progress('recovering', `${failure.message}，正在以 ${rate} 倍速重新加载并恢复播放位置。`);
          ignoredDialog = mediaLoadError(doc);
          activeMedia.pause();
          recoveryFailure = undefined;
          const reloadFailure = await reloadMedia(position);
          scope.check();
          if (interrupted()) return;
          if (!ownsMedia()) { cancelled(); return; }
          const loadFailed = recoveryFailure ?? reloadFailure;
          if (loadFailed) { failure = loadFailed; continue; }
          await mediaSettings.applyRate(true);
          if (interrupted()) return;
          if (!mediaLoadError(doc)) ignoredDialog = '';
          if (!preferences().autoResume) {
            progress('manual-play', `已恢复播放位置（${mediaSettings.describeRate()}），自动续播已关闭，请手动播放。`);
            return;
          }
          await waitForFace();
          await scope.wait(1000);
          if (interrupted()) return;
          if (!preferences().autoResume) { progress('manual-play', '验证已结束，自动续播已关闭，请手动播放。'); return; }
          await mediaSettings.applyRate();
          if (interrupted()) return;
          const result = await playRecoveredMedia();
          scope.check();
          if (interrupted()) return;
          if (!result.ok && result.blocked) { finish(attention(result.message)); return; }
          const playFailed = recoveryFailure ?? (result.ok ? undefined : result);
          if (playFailed) { failure = playFailed; continue; }
          progress('playing', `已恢复播放（${mediaSettings.describeRate()}）。`);
          return;
        }
      } catch {
        if (!settled && generation === playbackGeneration) {
          try { scope.check(); finish(attention('视频播放恢复失败，请手动检查播放器后继续学习。')); }
          catch { cancelled(); }
        }
      } finally {
        recovering = false;
        flushQuizResume();
      }
    }

    function onError(): void {
      const failure = mediaFailure(activeMedia);
      if (failure) void recoverMedia(failure);
    }

    async function playMedia(): Promise<void> {
      const generation = playbackGeneration;
      const verified = await waitForFace();
      if (verified && !preferences().autoResume) {
        progress('manual-play', '验证已结束，自动续播已关闭，请手动播放。');
        return;
      }
      await mediaSettings.applyRate();
      if (settled || recovering || activeMedia.ended || generation !== playbackGeneration || timers.skip !== undefined
          || quizBlocked || quiz?.isBlocking()
          || (quizWasShown && !preferences().autoResume)) return;
      const result = await playWithAutoplayResult(activeMedia);
      if (settled || recovering || scope.signal.aborted || generation !== playbackGeneration || quizBlocked || quiz?.isBlocking()) return;
      scope.check();
      if (!result.ok) {
        if (result.blocked) finish(attention(result.message));
        else await recoverMedia(result);
      } else onPlaying();
    }

    async function playFunction(): Promise<void> {
      if (settled || scope.signal.aborted || recovering || resumePending || faceWait || activeMedia.ended || timers.skip !== undefined) return;
      const face = hasFace();
      if (!face && (quizBlocked || quiz?.isBlocking())) return;
      if (!preferences().autoResume && !face) return;
      resumePending = true;
      const generation = playbackGeneration;
      try {
        const verified = await waitForFace();
        if (!preferences().autoResume) {
          if (verified) progress('manual-play', '验证已结束，自动续播已关闭，请手动播放。');
          return;
        }
        if (activeMedia.ended === false) {
          await scope.wait(1000);
          if (settled || scope.signal.aborted || recovering || generation !== playbackGeneration) return;
          if (!preferences().autoResume) { progress('manual-play', '自动续播已关闭，请手动播放。'); return; }
          await playMedia();
        }
      } catch {
        if (!settled && !scope.signal.aborted && generation === playbackGeneration) void recoverMedia();
      } finally {
        resumePending = false;
        flushQuizResume();
      }
    }

    if (scope.signal.aborted) {
      cancelled();
      return;
    }
    activeMedia.addEventListener('pause', playFunction);
    activeMedia.addEventListener('ended', onEnded);
    activeMedia.addEventListener('error', onError);
    activeMedia.addEventListener('playing', onPlaying);
    activeMedia.addEventListener('ratechange', onRateChange);
    scope.signal.addEventListener('abort', cancelled, { once: true });
    // Install cleanup before the speed menu's asynchronous initialization can be cancelled.
    scope.add(cleanup);
    const initialGeneration = playbackGeneration;
    const initialize = async (): Promise<void> => {
      scope.check();
      if (settled) return;
      fixedVideoProgress(doc);
      if (isVideo && quizPolicy !== 'ignore') {
        quiz = watchVideoQuiz(doc, {
          mode: quizPolicy, signal: scope.signal, resolve: resolveQuiz, onState: onQuizState,
          canAutoContinue: () => preferences().autoResume,
          isCurrent: () => ownsMedia() && !finishPassedMedia(),
        });
        if (settled) { quiz.dispose(); return; }
      }
      // “静音播放”直接映射到媒体元素的 muted 标志。
      mediaSettings.applyMute();
      // 保留平台已恢复的有效播放进度；仅在无效位置或卡在末尾未结束时归零。
      if (activeMedia.ended) onEnded();
      else if (!quizBlocked) {
        const current = activeMedia.currentTime;
        const duration = activeMedia.duration;
        const atTail = Number.isFinite(duration) && duration > 5 && current >= duration - 1;
        if (!Number.isFinite(current) || current < 0 || atTail) activeMedia.currentTime = 0;
      }
      if (settled) return;

      timers.reload = entry.owner.setInterval(() => {
        if (settled || recovering || timers.skip !== undefined) return;
        if (activeMedia.ended) { onEnded(); return; }
        if (isVideo && hasVideoSeekRestriction(doc) && mediaSettings.setMaxSafeRate(2)) {
          void mediaSettings.applyRate(true).then(() => onRateChange()).catch(() => undefined);
        }
        if (hasFace()) { stallCheck = undefined; void playFunction(); return; }
        const dialog = mediaLoadError(doc);
        if (!dialog) ignoredDialog = '';
        const failure = mediaFailure(activeMedia, dialog === ignoredDialog ? '' : dialog);
        if (failure) { stallCheck = undefined; void recoverMedia(failure); return; }
        if (!activeMedia.paused && !quizBlocked && !quiz?.isBlocking()) {
          const current = activeMedia.currentTime;
          const now = Date.now();
          if (!stallCheck || !Number.isFinite(current) || Math.abs(current - stallCheck.time) >= 0.5) {
            stallCheck = Number.isFinite(current) ? { time: current, at: now } : undefined;
          } else if (now - stallCheck.at >= STALL_TIMEOUT_MS) {
            stallCheck = undefined;
            void recoverMedia({ message: '音视频缓冲停滞', transient: true });
          }
        } else {
          stallCheck = undefined;
        }
      }, 3000);

      const generation = playbackGeneration;
      await mediaSettings.applyRate();
      if (settled || generation !== playbackGeneration) return;
      timers.start = entry.owner.setTimeout(() => {
        if (!quizWasShown) void playMedia().catch(() => { if (!settled && generation === playbackGeneration) void recoverMedia(); });
      }, 200);
    };
    void initialize().catch(error => {
      if (settled) return;
      if (initialGeneration !== playbackGeneration) return;
      if (scope.signal.aborted) { cancelled(); return; }
      if (error instanceof DOMException && error.name === 'AbortError') { cancelled(); return; }
      void recoverMedia();
    });
  });
}

async function waitForPdfReader(win: StudyPageWindow, scope: StudyTaskScope): Promise<HTMLIFrameElement | undefined> {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    scope.check();
    const frame = findPdfReaderFrame(win.document);
    if (frame?.contentWindow) return frame;
    await scope.wait(200);
  }
  return undefined;
}

async function finishCoursewareJob(win: StudyPageWindow, scope: StudyTaskScope): Promise<StudyTaskOutcome> {
  if (typeof win.finishJob !== 'function') return attention('当前课件缺少 finishJob 接口，请手动完成阅读。');
  scope.check();
  win.finishJob();
  await scope.wait(3000);
  return acted('已调用课件阅读接口，等待目录绿勾确认。');
}

async function runPdfCourseware(win: StudyPageWindow, scope: StudyTaskScope): Promise<StudyTaskOutcome> {
  const frame = await waitForPdfReader(win, scope);
  if (!frame) {
    if (typeof win.finishJob === 'function' && win.document.querySelector('#img.imglook img')) {
      return finishCoursewareJob(win, scope);
    }
    return attention('PDF 阅读器尚未加载完成，请稍后重试。');
  }
  try {
    await scrollPdfReaderToBottom(frame, scope.signal);
  } catch (error) {
    if (scope.signal.aborted || (error instanceof DOMException && error.name === 'AbortError')) throw error;
    return attention(error instanceof Error && error.message ? error.message : 'PDF 未能自动滚动到底部，请手动完成。');
  }
  scope.check();
  await scope.wait(3000);
  return acted('已将 PDF 滚动到最下面，等待平台确认。');
}

async function runCourseware(win: StudyPageWindow, scope: StudyTaskScope): Promise<StudyTaskOutcome> {
  if (isPdfCoursewareWindow(win) || findPdfReaderFrame(win.document)) return runPdfCourseware(win, scope);
  return finishCoursewareJob(win, scope);
}

async function runAudioPpt(win: StudyPageWindow, scope: StudyTaskScope): Promise<StudyTaskOutcome> {
  if (typeof win.swiperNext !== 'function') return attention('带音频 PPT 缺少翻页接口，请手动完成阅读。');
  const slides = win.document.querySelectorAll('.swiper-container .swiper-slide').length;
  if (!slides) return attention('带音频 PPT 尚未加载幻灯片，请稍后重试。');
  for (const audio of win.document.querySelectorAll('audio')) {
    const previousMuted = audio.muted;
    const mute = (): void => { audio.muted = true; };
    scope.on(audio, 'play', mute);
    if (!audio.paused) mute();
    scope.add(() => { if (audio.muted) audio.muted = previousMuted; });
  }
  for (let index = 0; index < slides; index += 1) {
    scope.check();
    win.swiperNext();
    await scope.wait(1000);
  }
  await scope.wait(3000);
  return acted('带音频 PPT 已按页翻阅，等待目录绿勾确认。');
}

function readTimedBookMaxPage(win: StudyPageWindow, jumper: HTMLInputElement): number | undefined {
  const candidates: unknown[] = [win.epage, jumper.getAttribute('max')];
  for (const selector of ['.totalPage', '#totalPage', '#pagecount', '.pageCount']) {
    const text = win.document.querySelector(selector)?.textContent ?? '';
    const match = text.match(/(\d+)/);
    if (match) candidates.push(match[1]);
  }
  const parentText = jumper.parentElement?.textContent ?? '';
  const slashMatch = parentText.match(/\/\s*(\d+)/);
  if (slashMatch) candidates.push(slashMatch[1]);
  for (const raw of candidates) {
    const parsed = typeof raw === 'number' ? raw : Number.parseInt(String(raw ?? ''), 10);
    if (Number.isSafeInteger(parsed) && parsed >= 1 && parsed <= 100_000) return parsed;
  }
  return undefined;
}

function timedBookTargetPages(maxPage: number | undefined): string[] {
  if (maxPage === undefined) return ['5', '7'];
  if (maxPage <= 1) return ['1'];
  const second = Math.min(7, maxPage);
  const first = Math.min(5, Math.max(1, second - 1));
  return first === second ? [String(second)] : [String(first), String(second)];
}

async function readTimedBook(win: StudyPageWindow, scope: StudyTaskScope): Promise<StudyTaskOutcome> {
  const initialDocument = win.document;
  const checkDocument = (): void => {
    scope.check();
    if (win.document !== initialDocument) throw new DOMException('阅读子页面已变更。', 'AbortError');
  };
  if (!win.document.querySelector('#reader')) {
    if (typeof win.readweb?.goto !== 'function' || win.epage === undefined) return attention('书籍缺少末页跳转接口，请手动阅读。');
    await scope.wait(5000);
    checkDocument();
    win.readweb.goto(win.epage);
    return acted('已跳转书籍末页，等待目录绿勾确认。');
  }
  if (typeof win.require !== 'function') return attention('长时阅读模块尚未就绪，请稍后重试。');
  let reader: { goPage?: unknown } | undefined;
  win.require(['reader'], value => {
    if (!scope.signal.aborted && value && (typeof value === 'object' || typeof value === 'function')) reader = value as { goPage?: unknown };
  });
  const deadline = Date.now() + 30000;
  while ((!reader || !win.document.querySelector('.readerPager')) && Date.now() < deadline) await scope.wait(200);
  const jumper = win.document.querySelector<HTMLInputElement>('#pagejump');
  if (!reader?.goPage || !jumper) return attention('长时阅读翻页接口未准备好，请手动完成。');
  const parsed = Number.parseInt(new URL(win.location.href).searchParams.get('timing') || '60', 10);
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 86400) return attention('长时阅读的 timing 参数无效，已保留人工处理。');
  const interval = (parsed + 3) * 1000;
  const targetPages = timedBookTargetPages(readTimedBookMaxPage(win, jumper));
  await scope.wait(3000);
  for (const page of targetPages) {
    await scope.wait(interval);
    checkDocument();
    jumper.value = page;
    const EventClass = win.document.defaultView?.Event ?? Event;
    jumper.dispatchEvent(new EventClass('change'));
  }
  await scope.wait(interval);
  const pager = Array.from(win.document.querySelectorAll<HTMLElement>('.readerPager')).find(element => element.style.zIndex === '101');
  if (!pager) return attention('已完成阅读等待，但没有找到结束阅读按钮，请手动确认。');
  checkDocument();
  pager.click();
  return acted('长时阅读已按原页面流程跳页，等待目录绿勾确认。');
}

async function runBook(entry: DiscoveredStudyTask, scope: StudyTaskScope): Promise<StudyTaskOutcome> {
  let win = entry.owner;
  if (entry.element?.tagName === 'IFRAME') {
    try {
      const child = (entry.element as HTMLIFrameElement).contentWindow as StudyPageWindow | null;
      if (!child || !child.document) return attention('阅读子页面尚未加载，请稍后重试。');
      win = child;
    } catch { return attention('阅读子页面跨域，无法关联并操作该任务，请手动阅读。'); }
  }
  return readTimedBook(win, scope);
}

async function runHyperlink(entry: DiscoveredStudyTask, scope: StudyTaskScope): Promise<StudyTaskOutcome> {
  const link = entry.element as HTMLElement | undefined;
  if (!link) return attention('没有找到链接阅读入口。');
  scope.check();
  const original = link.onclick;
  try {
    link.onclick = () => false;
    link.click();
  } finally { link.onclick = original; }
  await scope.wait(3000);
  return acted('已触发链接阅读，等待目录绿勾确认。');
}

export async function runStudyTask(entry: DiscoveredStudyTask, scope: StudyTaskScope, preferences: () => StudyPreferences, report: ReportProgress = () => {}, control?: StudyMediaControl, resolveQuiz?: VideoQuizResolver): Promise<StudyTaskOutcome> {
  scope.check();
  switch (entry.task.type) {
    case 'video': return runMedia(entry, scope, preferences, report, control, resolveQuiz);
    case 'courseware': return runCourseware(entry.owner, scope);
    case 'audio-ppt': return runAudioPpt(entry.owner, scope);
    case 'book': return runBook(entry, scope);
    case 'hyperlink': return runHyperlink(entry, scope);
    case 'chapter-test': return { status: 'skipped', message: '章节测验暂不处理；若阻止目录出现绿勾，请手动完成。' };
  }
}
