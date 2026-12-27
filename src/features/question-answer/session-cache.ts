import { localQuestionContentKey, remapAnswer } from '../local-question-bank/matching';
import { normalizeAnswer } from './normalize';
import type { AnswerResult, AnswerSourceMode, ApplicableAnswer, QuestionSnapshot } from './types';

export const SESSION_CACHE_KEY = 'toolbox.question-answer.session-cache.v1';
const MAX_ENTRIES = 500;
const MAX_BYTES = 2 * 1024 * 1024;
const CACHE_TAG = {
  text: '本次缓存',
  title: '命中本次会话缓存，未消耗接口额度；点击「重试本题」或「重新生成并覆盖」可重新查询',
} as const;

export type SessionCacheOrigin = 'bank' | 'bank-ai' | 'ai';

export interface SessionCacheStorage {
  get(keys: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string): Promise<void>;
}

interface SessionCacheEntry {
  key: string;
  kind: 'content' | 'fingerprint';
  origin: SessionCacheOrigin;
  model?: string;
  question: QuestionSnapshot;
  answer: ApplicableAnswer;
  text: string;
  tags?: AnswerResult['tags'];
  updatedAt: number;
}

interface SessionCacheKey {
  key: string;
  kind: 'content' | 'fingerprint';
}

function defaultStorage(): SessionCacheStorage {
  return chrome.storage.session;
}

function stripQuestionForCache(question: QuestionSnapshot): QuestionSnapshot {
  const copy: QuestionSnapshot = {
    key: question.key,
    fingerprint: question.fingerprint,
    number: question.number,
    kind: question.kind,
    stem: question.stem,
    options: question.options.map(option => ({ id: option.id, label: option.label, text: option.text })),
    fields: question.fields.map(field => ({
      id: field.id,
      ...(field.options ? { options: field.options.map(option => ({ id: option.id, label: option.label, text: option.text })) } : {}),
    })),
    children: question.children.map(child => ({
      id: child.id,
      stem: child.stem,
      options: child.options.map(option => ({ id: option.id, label: option.label, text: option.text })),
    })),
    images: [],
    supported: question.supported,
    ...(question.program ? { program: { language: question.program.language } } : {}),
  };
  return copy;
}

export function sessionCacheKey(question: QuestionSnapshot): SessionCacheKey | undefined {
  if (!question.supported || question.kind === 'unsupported' || question.textRecognition) return undefined;
  const content = localQuestionContentKey(question);
  if (content) return { key: `c:${content}`, kind: 'content' };
  if (!question.fingerprint) return undefined;
  return {
    key: `f:${question.kind}:${question.fingerprint}:${question.program?.language ?? ''}`,
    kind: 'fingerprint',
  };
}

function isValidEntry(value: unknown): value is SessionCacheEntry {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const item = value as Partial<SessionCacheEntry>;
  return typeof item.key === 'string'
    && (item.kind === 'content' || item.kind === 'fingerprint')
    && (item.origin === 'bank' || item.origin === 'bank-ai' || item.origin === 'ai')
    && typeof item.text === 'string'
    && typeof item.updatedAt === 'number'
    && Boolean(item.question && typeof item.question === 'object')
    && Boolean(item.answer && typeof item.answer === 'object');
}

let queue = Promise.resolve();
function serialize<T>(operation: () => Promise<T>): Promise<T> {
  const next = queue.then(operation);
  queue = next.then(() => undefined, () => undefined);
  return next;
}

async function readEntries(storage: SessionCacheStorage): Promise<SessionCacheEntry[]> {
  const record = await storage.get(SESSION_CACHE_KEY);
  const raw = record[SESSION_CACHE_KEY] as { version?: unknown; entries?: unknown } | undefined;
  if (!raw || raw.version !== 1 || !Array.isArray(raw.entries)) return [];
  return raw.entries.filter(isValidEntry);
}

function pruneEntries(entries: SessionCacheEntry[]): SessionCacheEntry[] {
  const sorted = [...entries].sort((left, right) => right.updatedAt - left.updatedAt).slice(0, MAX_ENTRIES);
  const encoder = new TextEncoder();
  while (sorted.length > 0 && encoder.encode(JSON.stringify({ version: 1, entries: sorted })).byteLength > MAX_BYTES) {
    sorted.pop();
  }
  return sorted;
}

async function writeEntries(storage: SessionCacheStorage, entries: SessionCacheEntry[]): Promise<void> {
  if (!entries.length) {
    await storage.remove(SESSION_CACHE_KEY);
    return;
  }
  await storage.set({ [SESSION_CACHE_KEY]: { version: 1, entries: pruneEntries(entries) } });
}

function matchesSource(entry: SessionCacheEntry, sourceMode: AnswerSourceMode, aiModel?: string): boolean {
  if (sourceMode === 'bank') return entry.origin === 'bank' || entry.origin === 'bank-ai';
  if (sourceMode === 'ai') return entry.origin === 'ai' && Boolean(aiModel) && entry.model === aiModel;
  return entry.origin === 'bank' || entry.origin === 'bank-ai'
    || (entry.origin === 'ai' && Boolean(aiModel) && entry.model === aiModel);
}

export function lookupSessionCache(
  question: QuestionSnapshot,
  sourceMode: AnswerSourceMode,
  aiModel?: string,
  storage: SessionCacheStorage = defaultStorage(),
): Promise<AnswerResult | undefined> {
  const descriptor = sessionCacheKey(question);
  if (!descriptor) return Promise.resolve(undefined);
  return serialize(async () => {
    const entries = await readEntries(storage);
    const candidates = entries.filter(entry => entry.key === descriptor.key && matchesSource(entry, sourceMode, aiModel));
    if (!candidates.length) return undefined;
    // In prefer-bank mode, prefer bank entries over AI entries.
    candidates.sort((left, right) => {
      const rank = (origin: SessionCacheOrigin) => (origin === 'bank' || origin === 'bank-ai' ? 0 : 1);
      if (sourceMode === 'prefer-bank' && rank(left.origin) !== rank(right.origin)) {
        return rank(left.origin) - rank(right.origin);
      }
      return right.updatedAt - left.updatedAt;
    });
    for (const candidate of candidates) {
      const mapped = candidate.kind === 'content'
        ? remapAnswer(candidate.question, question, candidate.answer)
        : normalizeAnswer(question, candidate.answer);
      if (!mapped) continue;
      candidate.updatedAt = Date.now();
      await writeEntries(storage, entries);
      const baseTags = (candidate.tags ?? []).filter(tag => tag.text !== CACHE_TAG.text);
      return {
        status: 'answer',
        source: candidate.origin,
        text: candidate.text,
        answer: mapped,
        tags: [...baseTags, CACHE_TAG],
      };
    }
    return undefined;
  });
}

export function saveSessionCache(
  question: QuestionSnapshot,
  result: AnswerResult,
  aiModel?: string,
  storage: SessionCacheStorage = defaultStorage(),
): Promise<void> {
  if (result.status !== 'answer' || !result.answer) return Promise.resolve();
  if (result.source !== 'bank' && result.source !== 'bank-ai' && result.source !== 'ai') return Promise.resolve();
  const origin: SessionCacheOrigin = result.source;
  const descriptor = sessionCacheKey(question);
  if (!descriptor) return Promise.resolve();
  if (origin === 'ai' && !aiModel) return Promise.resolve();
  const bucket = origin === 'ai' ? 'ai' : 'bank';
  const entry: SessionCacheEntry = {
    key: descriptor.key,
    kind: descriptor.kind,
    origin,
    ...(origin === 'ai' ? { model: aiModel } : {}),
    question: stripQuestionForCache(question),
    answer: result.answer,
    text: result.text.slice(0, 32000),
    ...(result.tags?.length ? { tags: result.tags.filter(tag => tag.text !== CACHE_TAG.text) } : {}),
    updatedAt: Date.now(),
  };
  return serialize(async () => {
    const entries = await readEntries(storage);
    const filtered = entries.filter(item => {
      const itemBucket = item.origin === 'ai' ? 'ai' : 'bank';
      return !(item.key === entry.key && itemBucket === bucket);
    });
    filtered.push(entry);
    await writeEntries(storage, filtered);
  });
}

export function clearSessionCache(
  scope: 'all' | 'bank' | 'ai' = 'all',
  storage: SessionCacheStorage = defaultStorage(),
): Promise<number> {
  return serialize(async () => {
    if (scope === 'all') {
      await storage.remove(SESSION_CACHE_KEY);
      return 0;
    }
    const entries = await readEntries(storage);
    const next = entries.filter(entry => (scope === 'ai' ? entry.origin !== 'ai' : entry.origin === 'ai'));
    await writeEntries(storage, next);
    return next.length;
  });
}

export function countSessionCache(storage: SessionCacheStorage = defaultStorage()): Promise<number> {
  return serialize(async () => (await readEntries(storage)).length);
}
