import type { AnswerPageCommand, AnswerPageResult, ApplicableAnswer, PreparedQuestion, QuestionPageSnapshot, QuestionSnapshot } from './types';
import { QUESTION_MARKDOWN_LIMIT } from './types';

const object = (value: unknown): value is Record<string, unknown> => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const text = (value: unknown, max = 1000): value is string => typeof value === 'string' && value.length <= max;
const list = (value: unknown, check: (item: unknown) => boolean, max = 200): boolean => Array.isArray(value) && value.length <= max && value.every(check);
const strings = (value: unknown, max = 32000) => list(value, item => text(item, max));
const option = (value: unknown) => object(value) && text(value.id) && text(value.label) && text(value.text, 16000);
const imageData = (value: unknown): value is string => text(value, 4_000_000) && /^data:image\/(?:png|jpeg|webp|gif);base64,[a-zA-Z0-9+/=]+$/.test(value);
const program = (value: unknown): boolean => {
  if (!object(value) || !Object.keys(value).every(key => key === 'language')) return false;
  const language = value.language;
  return typeof language === 'string' && language.length <= 100 && Boolean(language.trim());
};

export function isQuestionTextRecognition(value: unknown): boolean {
  if (!object(value) || !Object.keys(value).every(key => ['status', 'unresolvedCount', 'unresolved'].includes(key))
      || !['pending', 'partial', 'unavailable'].includes(String(value.status))
      || !Number.isSafeInteger(value.unresolvedCount) || (value.unresolvedCount as number) < 1 || (value.unresolvedCount as number) > 128000) return false;
  let count = 0;
  let size = 0;
  return list(value.unresolved, item => {
    if (!object(item) || !Object.keys(item).every(key => ['raw', 'count'].includes(key)) || !text(item.raw, 32000)
        || !item.raw.length || !Number.isSafeInteger(item.count) || item.count !== Array.from(item.raw).length) return false;
    count += item.count as number; size += item.raw.length;
    return size <= 128000;
  }, 1024) && count === value.unresolvedCount;
}

function imageReferences(value: unknown): boolean {
  if (!Array.isArray(value) || value.length > 16) return false;
  let size = 0;
  return value.every(item => {
    if (imageData(item)) { size += item.length; return size <= 12_000_000; }
    return text(item, 4096) && /^https:\/\//.test(item);
  });
}

export function isQuestionSnapshot(value: unknown): value is QuestionSnapshot {
  return object(value) && text(value.key) && text(value.fingerprint) && text(value.number)
    && ['single', 'multiple', 'judgement', 'completion', 'line', 'fill', 'reader', 'program', 'unsupported'].includes(String(value.kind))
    && text(value.stem, 32000) && typeof value.supported === 'boolean'
    && (value.forceWritable === undefined || value.forceWritable === true)
    && (value.markdown === undefined || text(value.markdown, QUESTION_MARKDOWN_LIMIT))
    && (value.program === undefined || program(value.program))
    && (value.reason === undefined || text(value.reason, 1000)) && list(value.options, option)
    && (value.textRecognition === undefined || isQuestionTextRecognition(value.textRecognition))
    && list(value.fields, field => object(field) && text(field.id) && (field.options === undefined || list(field.options, option)))
    && list(value.children, child => object(child) && text(child.id) && text(child.stem, 16000) && list(child.options, option))
    && imageReferences(value.images);
}

export function isApplicableAnswer(value: unknown): value is ApplicableAnswer {
  if (!object(value)) return false;
  return Object.keys(value).every(key => ['choices', 'texts', 'matches', 'children', 'code'].includes(key))
    && (value.choices === undefined || strings(value.choices, 1000))
    && (value.texts === undefined || strings(value.texts))
    && (value.matches === undefined || strings(value.matches, 1000))
    && (value.code === undefined || text(value.code, 32000))
    && (value.children === undefined || list(value.children, child => object(child) && text(child.id) && strings(child.choices, 1000)));
}

export function isPreparedQuestion(value: unknown): value is PreparedQuestion {
  if (!object(value) || !isQuestionSnapshot(value.question) || !text(value.suggestionTitle, 32000) || !text(value.suggestionOptions, 64000)) return false;
  if (!Array.isArray(value.images) || value.images.length > 16) return false;
  if (value.omittedImages !== undefined && (!Array.isArray(value.omittedImages) || !value.omittedImages.length
      || value.omittedImages.length + value.images.length !== value.question.images.length
      || new Set(value.omittedImages).size !== value.omittedImages.length
      || !value.omittedImages.every((n: unknown) => typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 16)
      || Math.max(...value.omittedImages) > value.question.images.length)) return false;
  let size = 0;
  return value.images.every(image => {
    if (!imageData(image)) return false;
    size += image.length;
    return size <= 12_000_000;
  });
}

export function isQuestionPageSnapshot(value: unknown): value is QuestionPageSnapshot {
  return object(value) && text(value.documentKey) && text(value.scopeKey)
    && ['chapter-test', 'homework', 'exam', 'zjooc-test', 'unsupported'].includes(String(value.scene))
    && list(value.questions, isQuestionSnapshot, 300) && typeof value.complete === 'boolean' && typeof value.allLoaded === 'boolean'
    && (value.reason === undefined || text(value.reason))
    && (value.loadingQuestions === undefined || value.loadingQuestions === true)
    && (value.pagination === undefined || (object(value.pagination) && text(value.pagination.examKey) && text(value.pagination.index) && typeof value.pagination.hasNext === 'boolean' && (value.pagination.canFullPreview === undefined || typeof value.pagination.canFullPreview === 'boolean')))
    && typeof value.canSave === 'boolean' && typeof value.canSubmit === 'boolean';
}

export function isFinishStartedAt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

export function isAnswerPageCommand(value: unknown): value is AnswerPageCommand {
  if (!object(value)) return false;
  if (value.action === 'inspect' || value.action === 'cancel') return true;
  if (value.action === 'finish-feedback') return typeof value.token === 'string' && /^[\w-]{1,100}$/.test(value.token)
    && (value.policy === 'save' || value.policy === 'submit')
    && (value.phase === 'read' ? isFinishStartedAt(value.startedAt)
      : (value.phase === 'watch' || value.phase === 'clear') && value.startedAt === undefined);
  if (!text(value.documentKey) || !text(value.scopeKey)) return false;
  if (value.action === 'next-question') return true;
  if (value.action === 'finish') return ['save', 'submit'].includes(String(value.policy))
    && list(value.expected, item => object(item) && text(item.key) && text(item.fingerprint) && text(item.version, 200000), 300);
  if (!text(value.key) || !text(value.fingerprint)) return false;
  if (value.force !== undefined && typeof value.force !== 'boolean') return false;
  if (value.action === 'read' || value.action === 'images' || value.action === 'scroll') return true;
  return value.action === 'write' && text(value.expectedVersion, 200000) && typeof value.replace === 'boolean' && isApplicableAnswer(value.answer)
    && (value.autoSaveBlanks === undefined || (typeof value.autoSaveBlanks === 'boolean' && (!value.autoSaveBlanks || Boolean(value.answer.texts?.length))));
}

function validBlankSaves(value: unknown, control: unknown): boolean {
  if (!object(control) || !isApplicableAnswer(control.answer) || !control.answer.texts) return false;
  const count = control.answer.texts.length;
  const seen = new Set<number>();
  return list(value, item => {
    if (!object(item) || typeof item.field !== 'number' || !Number.isInteger(item.field)
        || item.field < 1 || item.field > count || seen.has(item.field)) return false;
    seen.add(item.field);
    return typeof item.status === 'string' && ['manual', 'saved', 'unavailable', 'unconfirmed', 'failed'].includes(item.status);
  });
}

export function isAnswerPageResult(value: unknown): value is AnswerPageResult {
  return object(value) && typeof value.ok === 'boolean' && (value.error === undefined || text(value.error, 2000))
    && (value.warning === undefined || text(value.warning, 1000))
    && (value.blankSaves === undefined || (value.ok && validBlankSaves(value.blankSaves, value.control)))
    && (value.snapshot === undefined || isQuestionPageSnapshot(value.snapshot))
    && (value.prepared === undefined || isPreparedQuestion(value.prepared))
    && (value.outcome === undefined || value.outcome === 'saved' || value.outcome === 'submitted' || value.outcome === 'navigated')
    && (value.finishUnconfirmed === undefined || value.finishUnconfirmed === true && !value.ok)
    && (value.confirmedAfterReload === undefined || value.confirmedAfterReload === true && value.ok && Boolean(value.outcome))
    && (value.control === undefined || (object(value.control) && typeof value.control.ready === 'boolean'
      && (value.control.hasRichContent === undefined || typeof value.control.hasRichContent === 'boolean')
      && typeof value.control.hasContent === 'boolean' && typeof value.control.complete === 'boolean'
      && text(value.control.version, 200000) && isApplicableAnswer(value.control.answer)));
}
