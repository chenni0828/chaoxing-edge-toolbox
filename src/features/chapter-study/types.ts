import type { ApplicableAnswer, PreparedQuestion } from '../question-answer/types';

export const STUDY_RATES = [1, 1.25, 1.5, 1.75, 2, 2.25, 2.5, 2.75, 3, 3.5, 4, 6, 8, 16] as const;
export const STUDY_SETTINGS_KEY = 'toolbox.chapter-study.v1';
export type StudyStartMode = 'first-unfinished' | 'current-forward';
export type StudyAdvanceMode = 'auto-next' | 'pause-after-chapter';
export type StudyVideoQuiz = 'random' | 'ignore' | 'answer';
export type StudyAnswerFinish = 'save' | 'submit' | 'stay';
export interface StudyPreferences {
  version: 1; startMode: StudyStartMode; playbackRate: number; muted: boolean; videoQuiz: StudyVideoQuiz; autoResume: boolean;
  chapterAnswer?: boolean; chapterAnswerFinish?: StudyAnswerFinish; chapterAnswerSkipUnknown?: boolean;
  advanceMode?: StudyAdvanceMode;
  enableMedia?: boolean; enableCourseware?: boolean; enableHyperlink?: boolean;
}
export function defaultStudyPreferences(): StudyPreferences {
  return { version: 1, startMode: 'first-unfinished', playbackRate: 1, muted: true, videoQuiz: 'random', autoResume: true,
    chapterAnswer: true, chapterAnswerFinish: 'save', chapterAnswerSkipUnknown: true,
    advanceMode: 'auto-next', enableMedia: true, enableCourseware: true, enableHyperlink: true };
}
export function normalizeStudyPreferences(value: unknown): StudyPreferences {
  const result = defaultStudyPreferences();
  if (!value || typeof value !== 'object') return result;
  const input = value as Partial<StudyPreferences>;
  if (input.startMode === 'current-forward') result.startMode = input.startMode;
  if (input.advanceMode === 'pause-after-chapter') result.advanceMode = input.advanceMode;
  if (typeof input.playbackRate === 'number' && STUDY_RATES.some(rate => rate === input.playbackRate)) result.playbackRate = input.playbackRate;
  if (typeof input.muted === 'boolean') result.muted = input.muted;
  if (input.videoQuiz === 'ignore' || input.videoQuiz === 'answer') result.videoQuiz = input.videoQuiz;
  if (typeof input.autoResume === 'boolean') result.autoResume = input.autoResume;
  if (typeof input.chapterAnswer === 'boolean') result.chapterAnswer = input.chapterAnswer;
  if (typeof input.chapterAnswerSkipUnknown === 'boolean') result.chapterAnswerSkipUnknown = input.chapterAnswerSkipUnknown;
  if (input.chapterAnswerFinish === 'submit' || input.chapterAnswerFinish === 'stay') result.chapterAnswerFinish = input.chapterAnswerFinish;
  if (typeof input.enableMedia === 'boolean') result.enableMedia = input.enableMedia;
  if (typeof input.enableCourseware === 'boolean') result.enableCourseware = input.enableCourseware;
  if (typeof input.enableHyperlink === 'boolean') result.enableHyperlink = input.enableHyperlink;
  return result;
}
export type StudyTaskType = 'video' | 'courseware' | 'audio-ppt' | 'book' | 'hyperlink' | 'chapter-test';
export interface StudyTask { key: string; type: StudyTaskType; title: string; jobId: string; isTaskPoint: boolean }
export interface StudyUnsupportedJob { jobId: string; title: string; reason: string }
export interface StudyCardIdentity { chapterId: string; cardIndex: number }
export interface StudyFrameSnapshot {
  documentKey: string; tasks: StudyTask[]; cardReady: boolean; warning?: string;
  chapterId?: string; cardIndex?: number; attachmentInventoryReady?: boolean; attachmentJobIds?: string[]; finishedJobIds?: string[];
  unsupportedJobs?: StudyUnsupportedJob[];
}
export interface StudyTaskOutcome { status: 'acted' | 'skipped' | 'attention'; message: string; chapterIncomplete?: boolean }
export interface ChapterTestOutcome extends StudyTaskOutcome { draftSaveUnconfirmed?: true; frameChangedBeforeAnswer?: true }
interface StudyTaskIdentity { runId: string; taskKey: string; documentKey: string }
export type StudyPlaybackPhase = 'verification' | 'recovering' | 'playing' | 'manual-play' | 'video-quiz' | 'confirming';
export type StudyQuizEvent = StudyTaskIdentity & { quizId: string; sequence: number } & (
  | { phase: 'quiz-request'; prepared: PreparedQuestion }
  | { phase: 'quiz-cancel' }
);
export type StudyTaskProgress = StudyQuizEvent | (StudyTaskIdentity & { sequence: number; phase: StudyPlaybackPhase; message: string });
export type StudyQuizReply = StudyTaskIdentity & { action: 'quiz-reply'; quizId: string } & (
  | { decision: 'answer'; answer: ApplicableAnswer }
  | { decision: 'random' | 'cancel' }
);
export type StudyProgressReporter = (progress: StudyTaskProgress) => void;
export interface StudyNotice { runId: string; eventId: string; kind: 'verification' | 'failure' | 'clear'; message: string }
export interface StudyTarget extends StudyTask { frameId: number; documentId?: string; documentKey: string }
export interface StudyScanResult {
  targets: StudyTarget[]; cardReady: boolean; warnings: string[];
  pendingJobIds?: string[]; finishedJobIds?: string[]; unmatchedJobIds: string[];
  unsupportedJobs?: StudyUnsupportedJob[];
}
export type StudyPageRequest =
  | StudyQuizReply
  | { action: 'inspect' }
  | { action: 'configure'; preferences: StudyPreferences }
  | { action: 'run'; runId: string; taskKey: string; documentKey: string; preferences: StudyPreferences; verifiedJobId?: string; resumeOnly?: boolean }
  | { action: 'cancel'; runId: string }
  | { action: 'navigate'; chapterId: string; runId?: string }
  | { action: 'card'; cardIndex: number; runId?: string }
  | { action: 'refresh'; runId?: string };
export interface StudyPageResult { ok: boolean; error?: string; snapshot?: StudyFrameSnapshot; outcome?: StudyTaskOutcome; cacheMiss?: boolean }
export type StudyPhase = 'disabled' | 'unsupported' | 'waiting' | 'running' | 'verification' | 'recovering' | 'manual-play' | 'video-quiz' | 'confirming' | 'draft-review' | 'paused' | 'complete' | 'error';
export interface StudyState {
  phase: StudyPhase; running: boolean; message: string; chapterTitle: string; taskType?: StudyTaskType;
  completed: number; skipped: string[]; preferences: StudyPreferences;
}
export interface StudySession {
  courseKey: string; runId: string; anchorId: string; visited: string[]; skipped: string[];
  completed: number; paused: boolean; expectedChapterId?: string; finished?: boolean; startMode?: StudyStartMode;
  startedByUser?: boolean;
  lastChapterId?: string;
  reviewingDraftChapterId?: string;
  pendingDraftCredit?: string[];
  savedDrafts?: Array<StudyCardIdentity & { taskKey: string; jobId: string; label?: string }>;
}
export interface StudyController {
  getState(): StudyState;
  subscribe(listener: (state: StudyState) => void): () => void;
  start(): void;
  stop(): void;
  settingsChanged(): void;
  answerSettingsChanged(): void;
  updatePreferences(preferences: StudyPreferences): Promise<void>;
  dispose(): void;
}
export interface StudyRuntime {
  scan(signal: AbortSignal): Promise<StudyScanResult>;
  runTask(target: StudyTarget, runId: string, preferences: StudyPreferences, signal: AbortSignal, onProgress?: StudyProgressReporter): Promise<StudyTaskOutcome>;
  replyVideoQuiz(target: StudyTarget, reply: StudyQuizReply, signal: AbortSignal): Promise<void>;
  notify?(notice: StudyNotice): Promise<void>;
  page(request: StudyPageRequest, signal?: AbortSignal): Promise<StudyPageResult>;
  cancel(runId: string): void;
  configure(preferences: StudyPreferences): Promise<void>;
  readPreferences(): Promise<StudyPreferences>;
  writePreferences(preferences: StudyPreferences): Promise<void>;
  subscribePreferences(listener: (preferences: StudyPreferences) => void): () => void;
  readSession(courseKey: string): Promise<StudySession | undefined>;
  writeSession(session: StudySession): Promise<void>;
}
