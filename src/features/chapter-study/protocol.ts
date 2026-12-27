import { STUDY_RATES, type StudyCardIdentity, type StudyPageRequest, type StudyPageResult, type StudyPreferences, type StudySession, type StudyTaskProgress, type StudyNotice } from './types';
import { isPreparedQuestion } from '../question-answer/protocol';
import type { PreparedQuestion } from '../question-answer/types';

export const STUDY_PORT = 'toolbox:chapter-study:frame';
export const STUDY_WAKE = 'toolbox:chapter-study:wake';
export const STUDY_CANCEL = 'toolbox:chapter-study:cancel';
const taskTypes = new Set(['video', 'courseware', 'audio-ppt', 'book', 'hyperlink', 'chapter-test']);
const record = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const short = (value: unknown, max = 500): value is string => typeof value === 'string' && value.length <= max;
export const isStudyId = (value: unknown): value is string => typeof value === 'string' && /^[\w:-]{1,200}$/.test(value);
const isChapterId = (value: unknown): value is string => typeof value === 'string' && /^\d{1,30}$/.test(value);
const isCardIndex = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value < 1000;
const isJobList = (value: unknown): value is string[] => Array.isArray(value) && value.length <= 1000
  && value.every(jobId => short(jobId, 100) && Boolean(jobId));
export const isStudyCardIdentity = (value: unknown): value is StudyCardIdentity =>
  record(value) && isChapterId(value.chapterId) && isCardIndex(value.cardIndex);
export function isStudyQuizQuestion(value: unknown): value is PreparedQuestion {
  if (!isPreparedQuestion(value)) return false;
  const q = value.question;
  return q.supported && ['single', 'multiple', 'judgement'].includes(q.kind) && Boolean(q.key && q.fingerprint)
    && Boolean(q.stem.trim() || q.images.length) && !q.textRecognition && !q.program && !q.fields.length && !q.children.length
    && q.images.length === value.images.length && q.options.length >= 2 && q.options.length <= 60
    && q.options.every(option => Boolean(option.id && (option.text.trim() || q.images.length)))
    && new Set(q.options.map(option => option.id)).size === q.options.length;
}
export function isStudyProgress(value: unknown): value is StudyTaskProgress {
  if (!record(value) || !isStudyId(value.runId) || !short(value.taskKey, 300) || !isStudyId(value.documentKey)
      || !Number.isSafeInteger(value.sequence) || (value.sequence as number) <= 0) return false;
  if (value.phase === 'quiz-request' || value.phase === 'quiz-cancel') {
    return isStudyId(value.quizId) && (value.phase === 'quiz-cancel' || isStudyQuizQuestion(value.prepared));
  }
  return typeof value.phase === 'string' && ['verification', 'recovering', 'playing', 'manual-play', 'video-quiz', 'confirming'].includes(value.phase) && short(value.message);
}
export function progressMatches(progress: StudyTaskProgress, request: StudyPageRequest): boolean {
  return request.action === 'run' && progress.runId === request.runId
    && progress.taskKey === request.taskKey && progress.documentKey === request.documentKey;
}
export function isStudyNotice(value: unknown): value is StudyNotice {
  return record(value) && isStudyId(value.runId) && short(value.eventId, 800) && short(value.message)
    && typeof value.kind === 'string' && ['verification', 'failure', 'clear'].includes(value.kind);
}
export function isStudyPreferences(value: unknown): value is StudyPreferences {
  return record(value) && value.version === 1 && typeof value.startMode === 'string' && ['first-unfinished', 'current-forward'].includes(value.startMode)
    && typeof value.muted === 'boolean' && STUDY_RATES.some(rate => rate === value.playbackRate)
    && (value.videoQuiz === undefined || value.videoQuiz === 'random' || value.videoQuiz === 'ignore' || value.videoQuiz === 'answer')
    && (value.autoResume === undefined || typeof value.autoResume === 'boolean')
    && (value.chapterAnswer === undefined || typeof value.chapterAnswer === 'boolean')
    && (value.chapterAnswerSkipUnknown === undefined || typeof value.chapterAnswerSkipUnknown === 'boolean')
    && (value.chapterAnswerFinish === undefined || value.chapterAnswerFinish === 'save' || value.chapterAnswerFinish === 'submit' || value.chapterAnswerFinish === 'stay')
    && (value.advanceMode === undefined || value.advanceMode === 'auto-next' || value.advanceMode === 'pause-after-chapter')
    && (value.enableMedia === undefined || typeof value.enableMedia === 'boolean')
    && (value.enableCourseware === undefined || typeof value.enableCourseware === 'boolean')
    && (value.enableHyperlink === undefined || typeof value.enableHyperlink === 'boolean');
}
export function isStudyPageRequest(value: unknown): value is StudyPageRequest {
  if (!record(value)) return false;
  if ((value.action === 'navigate' || value.action === 'card' || value.action === 'refresh')
      && value.runId !== undefined && !isStudyId(value.runId)) return false;
  switch (value.action) {
    case 'inspect': case 'refresh': return true;
    case 'configure': return isStudyPreferences(value.preferences);
    case 'quiz-reply': {
      if (!isStudyId(value.runId) || !short(value.taskKey, 300) || !isStudyId(value.documentKey) || !isStudyId(value.quizId)) return false;
      if (value.decision === 'random' || value.decision === 'cancel') return value.answer === undefined;
      const answer = value.answer;
      return value.decision === 'answer' && record(answer) && Object.keys(answer).length === 1 && Array.isArray(answer.choices)
        && answer.choices.length > 0 && answer.choices.length <= 60 && answer.choices.every(id => short(id, 1000) && Boolean(id));
    }
    case 'run': return isStudyId(value.runId) && short(value.taskKey, 300) && isStudyId(value.documentKey) && isStudyPreferences(value.preferences)
      && (value.verifiedJobId === undefined || short(value.verifiedJobId, 100))
      && (value.resumeOnly === undefined || typeof value.resumeOnly === 'boolean');
    case 'cancel': return isStudyId(value.runId);
    case 'navigate': return isChapterId(value.chapterId);
    case 'card': return isCardIndex(value.cardIndex);
    default: return false;
  }
}
export function isStudyPageResult(value: unknown): value is StudyPageResult {
  if (!record(value) || typeof value.ok !== 'boolean' || (value.error !== undefined && !short(value.error))) return false;
  if (value.cacheMiss !== undefined && typeof value.cacheMiss !== 'boolean') return false;
  if (value.outcome !== undefined) {
    const outcome = value.outcome;
    if (!record(outcome) || typeof outcome.status !== 'string' || !['acted', 'skipped', 'attention'].includes(outcome.status) || !short(outcome.message)) return false;
    if (outcome.chapterIncomplete !== undefined && typeof outcome.chapterIncomplete !== 'boolean') return false;
  }
  if (value.snapshot !== undefined) {
    const snapshot = value.snapshot;
    if (!record(snapshot) || !isStudyId(snapshot.documentKey) || typeof snapshot.cardReady !== 'boolean'
        || (snapshot.warning !== undefined && !short(snapshot.warning)) || !Array.isArray(snapshot.tasks) || snapshot.tasks.length > 300) return false;
    if (snapshot.chapterId !== undefined && !isChapterId(snapshot.chapterId)) return false;
    if (snapshot.cardIndex !== undefined && !isStudyCardIdentity(snapshot)) return false;
    if (snapshot.attachmentInventoryReady !== undefined && typeof snapshot.attachmentInventoryReady !== 'boolean') return false;
    if (snapshot.attachmentJobIds !== undefined && !isJobList(snapshot.attachmentJobIds)) return false;
    if (snapshot.finishedJobIds !== undefined && !isJobList(snapshot.finishedJobIds)) return false;
    if (snapshot.unsupportedJobs !== undefined && (!Array.isArray(snapshot.unsupportedJobs) || snapshot.unsupportedJobs.length > 300
        || !snapshot.unsupportedJobs.every(item => record(item) && short(item.jobId, 100) && Boolean(item.jobId)
          && short(item.title, 300) && short(item.reason, 120)))) return false;
    if (!snapshot.tasks.every(task => record(task) && short(task.key, 300) && typeof task.type === 'string' && taskTypes.has(task.type)
        && short(task.title, 300) && short(task.jobId, 100) && typeof task.isTaskPoint === 'boolean')) return false;
  }
  return true;
}
export function isStudySession(value: unknown): value is StudySession {
  if (!record(value) || !short(value.courseKey, 300) || !isStudyId(value.runId) || !short(value.anchorId, 100)
      || typeof value.paused !== 'boolean' || !Number.isSafeInteger(value.completed) || (value.completed as number) < 0
      || (value.expectedChapterId !== undefined && !short(value.expectedChapterId, 100))
      || (value.lastChapterId !== undefined && !short(value.lastChapterId, 100))
      || (value.reviewingDraftChapterId !== undefined && !isChapterId(value.reviewingDraftChapterId))
      || (value.finished !== undefined && typeof value.finished !== 'boolean')
      || (value.startedByUser !== undefined && typeof value.startedByUser !== 'boolean')
      || (value.startMode !== undefined && value.startMode !== 'first-unfinished' && value.startMode !== 'current-forward')) return false;
  return Array.isArray(value.visited) && value.visited.length <= 5000 && value.visited.every(id => short(id, 100))
    && (value.pendingDraftCredit === undefined || (Array.isArray(value.pendingDraftCredit) && value.pendingDraftCredit.length <= 5000 && value.pendingDraftCredit.every(isChapterId)))
    && Array.isArray(value.skipped) && value.skipped.length <= 5000 && value.skipped.every(item => short(item, 500))
    && (value.savedDrafts === undefined || (Array.isArray(value.savedDrafts) && value.savedDrafts.length <= 5000
      && value.savedDrafts.every(draft => record(draft) && isStudyCardIdentity(draft) && short(draft.taskKey, 300)
        && short(draft.jobId, 100) && (draft.label === undefined || short(draft.label, 500)))));
}
