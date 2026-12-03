import { abortableDelay, type PacingWait } from '../answer-pacing/scheduler';
import { generateVideoQuizAnswer } from '../question-answer/client';
import type { ApplicableAnswer, PreparedQuestion } from '../question-answer/types';
import type { StudyQuizEvent, StudyQuizReply } from './types';

export type ResolveVideoQuiz = (prepared: PreparedQuestion, signal: AbortSignal, onStatus: (message: string) => void) => Promise<ApplicableAnswer | undefined>;

/** This resolver is installed in the top isolated document only. Secrets and provider pacing stay in the existing generation broker. */
export function createVideoQuizResolver(enabled: () => boolean, waitBeforeFill: PacingWait): ResolveVideoQuiz {
  return async (prepared, signal, onStatus) => {
    const started = Date.now();
    let answer: ApplicableAnswer | undefined;
    signal.throwIfAborted();
    if (enabled()) {
      try {
        const result = await generateVideoQuizAnswer(prepared, signal, onStatus);
        if (result.status === 'answer') answer = result.answer;
      } catch {
        signal.throwIfAborted();
        // The current quiz can continue with its random fallback after a provider failure.
      }
    }
    signal.throwIfAborted();
    if (!answer) onStatus('未获得可用的 AI 答案，将随机答题。');
    await waitBeforeFill(started, signal, onStatus);
    signal.throwIfAborted();
    return enabled() ? answer : undefined;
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
  function invalidate(decision: 'random' | 'cancel' = 'random'): void {
    if (!active) return;
    active.abort.abort();
    active.reply = { ...response(active.event), decision };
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
      if (!enabled()) { invalidate('cancel'); return; }
      void (async () => {
        let answer: ApplicableAnswer | undefined;
        try {
          answer = await resolve?.(event.prepared, quiz.abort.signal, text => { if (current(quiz) && !quiz.abort.signal.aborted) onStatus(text); });
        } catch {
          if (current(quiz) && !quiz.abort.signal.aborted) invalidate(enabled() ? 'random' : 'cancel');
          return;
        }
        if (!current(quiz) || quiz.abort.signal.aborted) return;
        if (!enabled()) { invalidate('cancel'); return; }
        quiz.reply = answer?.choices?.length ? { ...response(event), decision: 'answer', answer } : { ...response(event), decision: 'random' };
        await deliver(quiz);
      })();
    },
    dispose() { clear(); signal.removeEventListener('abort', clear); },
  };
}
