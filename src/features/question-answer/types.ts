export type QuestionKind = 'single' | 'multiple' | 'judgement' | 'completion' | 'line' | 'fill' | 'reader' | 'program' | 'unsupported';
export type AnswerSourceMode = 'prefer-bank' | 'bank' | 'ai';
export type AnswerGenerationMode = 'generate' | 'bank-lookup' | 'force-ai';
export type AnswerSource = 'bank' | 'bank-ai' | 'ai' | 'import' | 'local-bank';
export type CompletionPolicy = 'save' | 'submit' | 'stay';
export const ANSWER_PREFERENCES_KEY = 'toolbox.question-answer.preferences.v1';
export interface AnswerSourcesStatus {
  selection: AnswerSourceMode | null;
  autoSaveBlanks?: boolean;
  autoNextQuestion?: boolean;
  sessionCache?: boolean;
  sessionCacheCount?: number;
  bank: { configured: boolean; authorized: boolean };
  ai: { configured: boolean; authorized: boolean; enabled: boolean; supportsImages?: boolean };
}
export interface QuestionOption { id: string; label: string; text: string }
export interface QuestionField { id: string; options?: QuestionOption[] }
/** Programming questions carry the language selected on the page; the code itself is an answer. */
export interface QuestionProgram { language: string }
export interface QuestionChild { id: string; stem: string; options: QuestionOption[] }
export const QUESTION_MARKDOWN_LIMIT = 128_000;
export interface QuestionTextRecognition {
  status: 'pending' | 'partial' | 'unavailable';
  unresolvedCount: number;
  /** Page source codes, explicitly not the recovered visible text. */
  unresolved: Array<{ raw: string; count: number }>;
}
export interface QuestionSnapshot {
  key: string; fingerprint: string; number: string; kind: QuestionKind; stem: string;
  options: QuestionOption[]; fields: QuestionField[]; children: QuestionChild[]; images: string[];
  supported: boolean; reason?: string;
  /** A chapter question with a known control layout can accept a verified best-effort answer. */
  forceWritable?: true;
  program?: QuestionProgram;
  textRecognition?: QuestionTextRecognition;
  /** Read-only, fully formatted copy text captured alongside the question; never an answer input. */
  markdown?: string;
}
export interface ApplicableAnswer {
  choices?: string[]; texts?: string[]; matches?: string[]; code?: string;
  children?: Array<{ id: string; choices: string[] }>;
}
export interface AnswerControlSnapshot {
  ready: boolean; version: string; hasContent: boolean; complete: boolean; answer: ApplicableAnswer; error?: string;
  hasRichContent?: boolean;
}
export interface SingleQuestionPagination { examKey: string; index: string; hasNext: boolean; canFullPreview?: boolean }
export interface QuestionPageSnapshot {
  documentKey: string; scopeKey: string; scene: 'chapter-test' | 'homework' | 'exam' | 'zjooc-test' | 'unsupported';
  questions: QuestionSnapshot[]; complete: boolean; allLoaded: boolean; canSave: boolean; canSubmit: boolean; reason?: string;
  loadingQuestions?: true;
  pagination?: SingleQuestionPagination;
}
export interface QuestionTarget {
  frameId: number; documentId?: string; documentKey: string; scopeKey: string; question: QuestionSnapshot;
}
export interface ImportedAnswer { target: QuestionTarget; answer: ApplicableAnswer }
export interface PreparedQuestion {
  question: QuestionSnapshot; images: string[]; suggestionTitle: string; suggestionOptions: string;
  /** One-based positions of images unavailable for an explicitly best-effort AI request. */
  omittedImages?: number[];
}
export interface AnswerResult {
  status: 'answer' | 'no-answer'; source: AnswerSource; text: string; answer?: ApplicableAnswer;
  tags?: Array<{ text: string; title?: string; color?: string }>; message?: string;
}
export interface QuestionIdentity { documentKey: string; scopeKey: string; key: string; fingerprint: string }
export type AnswerPageCommand =
  | { action: 'inspect' }
  | ({ action: 'read' } & QuestionIdentity)
  | ({ action: 'scroll' } & QuestionIdentity)
  | ({ action: 'images'; force?: boolean } & QuestionIdentity)
  | ({ action: 'write'; expectedVersion: string; answer: ApplicableAnswer; replace: boolean; force?: boolean; autoSaveBlanks?: boolean } & QuestionIdentity)
  | { action: 'next-question'; documentKey: string; scopeKey: string }
  | { action: 'finish'; documentKey: string; scopeKey: string; policy: 'save' | 'submit';
      expected: Array<{ key: string; fingerprint: string; version: string }> }
  | ({ action: 'finish-feedback'; token: string; policy: 'save' | 'submit' } & (
      { phase: 'watch' | 'clear'; startedAt?: never } | { phase: 'read'; startedAt: number }))
  | { action: 'cancel' };
export interface BlankSaveResult {
  /** One-based index within this question, only for fields changed by this write. */
  field: number;
  status: 'manual' | 'saved' | 'unavailable' | 'unconfirmed' | 'failed';
}
export interface AnswerPageResult {
  ok: boolean; error?: string; warning?: string; snapshot?: QuestionPageSnapshot; control?: AnswerControlSnapshot;
  blankSaves?: BlankSaveResult[];
  prepared?: PreparedQuestion; outcome?: 'saved' | 'submitted' | 'navigated';
  finishUnconfirmed?: true; confirmedAfterReload?: true;
}
export type AnswerRowPhase = 'pending' | 'querying' | 'filled' | 'existing' | 'unsupported' | 'error' | 'needs-review';
export interface AnswerRow {
  id: string; target: QuestionTarget; phase: AnswerRowPhase; message: string; text: string;
  source?: AnswerSource; tags?: AnswerResult['tags'];
  currentAnswer?: ApplicableAnswer; readOnly?: boolean;
  blankSaves?: BlankSaveResult[];
  review?: {
    status: 'suspect' | 'uncertain';
    suggestedAnswer?: ApplicableAnswer;
    reason: string;
  };
}
export interface AnswerPaper {
  id: string; frameId: number; documentId?: string; documentKey: string; scopeKey: string;
  scene: QuestionPageSnapshot['scene']; allLoaded: boolean; complete: boolean; rowIds: string[];
  pagination?: SingleQuestionPagination;
}
export interface QuestionAnswerState {
  phase: 'idle' | 'scanning' | 'running' | 'paused' | 'complete' | 'error'; running: boolean;
  source: AnswerSourceMode | null; rows: AnswerRow[]; message: string;
  sources?: AnswerSourcesStatus; sourcesError?: string; sourceSaving?: boolean;
  selectedId?: string; activeId?: string; followProgress?: boolean;
  previewing?: boolean; previewStale?: boolean; papers?: AnswerPaper[];
  completion?: 'saving' | 'submitting' | 'saved' | 'submitted' | 'unconfirmed';
  reviewing?: boolean; reviewProgress?: string; reviewError?: string;
}
export interface QuestionAnswerController {
  getState(): QuestionAnswerState;
  subscribe(listener: (state: QuestionAnswerState) => void): () => void;
  start(): void; stop(options?: { preserveAutoNext?: boolean }): void; retry(id: string, replace?: boolean): void; setSource(source: AnswerSourceMode): void;
  setAutoSaveBlanks(enabled: boolean): void;
  setAutoNextQuestion?(enabled: boolean): void;
  setSessionCache?(enabled: boolean): void;
  clearSessionCache?(): void;
  refreshSources(): void; settingsChanged(): void; dispose(): void;
  preview?(): void; selectQuestion?(id: string): void; followProgress?(): void;
  reviewAnswers?(): void;
  forceAnswer?(id: string): void;
  applyImportedAnswers?(entries: ImportedAnswer[], source?: 'import' | 'local-bank'): Promise<void>;
}
export const ANSWER_FRAME_PORT = 'toolbox:question-answer:frames:v1';
export const ANSWER_GENERATION_PORT = 'toolbox:question-answer:generate:v1';
