import { abortableDelay, type PacingWait } from '../answer-pacing/scheduler';
import { AnswerConnectionError, generateQuestionAnswer, getAnswerSourcesStatus } from '../question-answer/client';
import { planAnswerSource } from '../question-answer/source-status';
import type { ApplicableAnswer, PreparedQuestion } from '../question-answer/types';
import type { StudyQuizEvent, StudyQuizReply } from './types';

const cancelled = () => new DOMException('视频题请求已取消。', 'AbortError');
export type ResolveVideoQuiz = (prepared: PreparedQuestion, signal: AbortSignal, onStatus: (message: string) => void) => Promise<ApplicableAnswer | undefined>;

/** This resolver is installed in the top isolated document only. Secrets and provider pacing stay in the existing generation broker. */
export function createVideoQuizResolver(enabled: () => boolean, waitBeforeFill: PacingWait): ResolveVideoQuiz {
  return async (prepared, signal, onStatus) => {
    const started = Date.now();
    const sources = await getAnswerSourcesStatus();
    signal.throwIfAborted();
    const selection = sources.selection;
    let answer: ApplicableAnswer | undefined;
    if (enabled() && selection && planAnswerSource(selection, sources).first) {
      try {
        // Streamed model tokens are not progress messages for the player.
        const result = await generateQuestionAnswer(prepared, selection, signal, () => {}, onStatus);
        if (result.status === 'answer') answer = result.answer;
      } catch (error) {
        if (signal.aborted || error instanceof AnswerConnectionError || (error instanceof Error && error.name === 'AbortError')) throw cancelled();
        // The provider could not supply an answer. The selected video strategy can still use its random fallback.
      }
    }
    signal.throwIfAborted();
    if (!answer) onStatus('未获得可用答案，将使用随机选项。');
    await waitBeforeFill(started, signal, onStatus);
    const latest = await getAnswerSourcesStatus();
    signal.throwIfAborted();
    if (latest.selection !== selection || latest.bank.authorized !== sources.bank.authorized || latest.ai.authorized !== sources.ai.authorized) throw cancelled();
    return answer;
  };
}

type QuizRequest = Extract<StudyQuizEvent, { phase: 'quiz-request' }>;
interface ActiveQuiz {
  event: QuizRequest;
  abort: AbortController;
  reply?: StudyQuizReply;
  delivering?: boolean;
  replay?: boolean;
}

/** One active popup per media task. A reconnect may ask for the same result while it is being delivered. */
export function createVideoQuizSession(
  signal: AbortSignal, resolve: ResolveVideoQuiz | undefined, enabled: () => boolean,
  reply: (command: StudyQuizReply) => Promise<void>, onStatus: (message: string) => void,
) {
  let active: ActiveQuiz | undefined;
  let sequence = 0;
  const current = (quiz: ActiveQuiz) => active === quiz && !signal.aborted;
  const clear = () => { const previous = active; active = undefined; previous?.abort.abort(); };
  signal.addEventListener('abort', clear, { once: true });

  async function deliver(quiz: ActiveQuiz): Promise<void> {
    if (quiz.delivering) { quiz.replay = true; return; }
    quiz.delivering = true;
    try {
      do {
        quiz.replay = false;
        if (!current(quiz) || !quiz.reply) return;
        try { await reply(quiz.reply); }
        catch {
          if (!current(quiz)) return;
          await abortableDelay(1000, signal).catch(() => {});
          quiz.replay = true;
        }
      } while (quiz.replay && current(quiz));
    } finally { quiz.delivering = false; }
  }
  const response = (event: QuizRequest) => ({
    action: 'quiz-reply' as const, runId: event.runId, documentKey: event.documentKey, taskKey: event.taskKey, quizId: event.quizId,
  });
  function invalidate(): void {
    if (!active) return;
    active.abort.abort();
    active.reply = { ...response(active.event), decision: 'cancel' };
    void deliver(active);
  }
  return {
    invalidate,
    receive(event: StudyQuizEvent) {
      if (signal.aborted || event.sequence < sequence) return;
      if (event.sequence === sequence) {
        if (active?.event.quizId === event.quizId && active.reply) void deliver(active);
        return;
      }
      sequence = event.sequence;
      if (event.phase === 'quiz-cancel') {
        if (active?.event.quizId === event.quizId) clear();
        return;
      }
      clear();
      const quiz: ActiveQuiz = { event, abort: new AbortController() };
      active = quiz;
      if (!enabled()) { invalidate(); return; }
      void (async () => {
        let answer: ApplicableAnswer | undefined;
        try {
          answer = await resolve?.(event.prepared, quiz.abort.signal, text => { if (current(quiz) && !quiz.abort.signal.aborted) onStatus(text); });
        } catch {
          // Provider failures are handled by the resolver; reaching here means cancellation or lost extension state.
          if (current(quiz) && !quiz.abort.signal.aborted) invalidate();
          return;
        }
        if (!current(quiz) || quiz.abort.signal.aborted) return;
        if (!enabled()) { invalidate(); return; }
        quiz.reply = answer?.choices?.length ? { ...response(event), decision: 'answer', answer } : { ...response(event), decision: 'random' };
        await deliver(quiz);
      })();
    },
    dispose() { clear(); signal.removeEventListener('abort', clear); },
  };
}
