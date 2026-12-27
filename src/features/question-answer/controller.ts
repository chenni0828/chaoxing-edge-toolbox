import type { ChapterTestOutcome, StudyTarget } from '../chapter-study/types';
import type { AnswerRuntime } from './client';
import type { AnswerFrameSnapshot } from './background';
import { planAnswerSource } from './source-status';
import { normalizeAnswer } from './normalize';
import {
  createReviewQuestion, isCompleteApplicableAnswer, sameApplicableAnswer,
  type QuestionReviewRequest, type QuestionReviewResult,
} from './review';
import { abortableDelay, type PacingWait } from '../answer-pacing/scheduler';
import type {
  AnswerControlSnapshot, AnswerGenerationMode, AnswerPageCommand, AnswerPaper, AnswerResult, AnswerRow, AnswerSourceMode, AnswerSourcesStatus, ApplicableAnswer, CompletionPolicy,
  ImportedAnswer, PreparedQuestion, QuestionAnswerController, QuestionAnswerState, QuestionTarget,
} from './types';

interface Dependencies {
  runtime: AnswerRuntime; isEnabled(): boolean;
  canPreview?(): boolean;
  getSources(): Promise<AnswerSourcesStatus>;
  saveSource(source: AnswerSourceMode): Promise<void>;
  setBlankAutoSave(enabled: boolean): Promise<void>;
  setAutoNextQuestion?(enabled: boolean): Promise<void>;
  setSessionCache?(enabled: boolean): Promise<void>;
  clearSessionCache?(): Promise<void>;
  autoNextRun?: {
    arm(examKey: string, fromIndex: string): Promise<void>;
    peek(): Promise<{ examKey: string; fromIndex: string } | null>;
    clear(): Promise<void>;
  };
  generate(prepared: PreparedQuestion, source: AnswerSourceMode, signal: AbortSignal, progress: (text: string) => void, status?: (text: string) => void, mode?: AnswerGenerationMode, bypassCache?: boolean): Promise<AnswerResult>;
  review?(request: QuestionReviewRequest, signal: AbortSignal, progress: (text: string) => void, status?: (text: string) => void): Promise<QuestionReviewResult>;
  waitBeforeFill?: PacingWait;
  watchInterval?: number;
}
type FindReloadedQuiz = (signal: AbortSignal) => Promise<StudyTarget | undefined>;
type FinishQuestion = Extract<AnswerPageCommand, { action: 'finish' }>['expected'][number];
export interface ChapterAnswerController extends QuestionAnswerController {
  runChapter(target: StudyTarget, signal: AbortSignal, policy: CompletionPolicy, readyDeadline?: number, findReloadedQuiz?: FindReloadedQuiz, skipUnknown?: boolean): Promise<ChapterTestOutcome>;
}
interface Run {
  abort: AbortController; chapter?: StudyTarget; policy?: CompletionPolicy; onlyId?: string; replace?: boolean;
  checkedVersions?: Map<string, string>;
  sources?: AnswerSourcesStatus;
  forceAi?: boolean;
  skipUnknown?: boolean;
  invalidated?: boolean;
  chapterReadyDeadline?: number;
  chapterDiscoveryRevision?: number;
  findReloadedQuiz?: FindReloadedQuiz;
  imported?: Map<string, ImportedAnswer>;
  importSource?: 'import' | 'local-bank';
  kind?: 'answer' | 'review';
  preserveAutoNext?: boolean;
}
const identity = (target: QuestionTarget) => ({ documentKey: target.documentKey, scopeKey: target.scopeKey, key: target.question.key, fingerprint: target.question.fingerprint });
const rowId = (target: QuestionTarget) => `${target.frameId}:${target.documentId ?? ''}:${target.documentKey}:${target.scopeKey}:${target.question.key}`;
const cancelled = () => new DOMException('答题已暂停。', 'AbortError');
const strictSubmitIncomplete = '提交前需要核实整卷题量、所有题目完成作答和平台提交入口，请留在当前测验核对。';
class ChapterTestFrameChanged extends Error {}
class NativeFinishRejected extends Error {}

function keepExistingFields(existing: ApplicableAnswer, generated: ApplicableAnswer): ApplicableAnswer {
  if (generated.texts) return { texts: generated.texts.map((text, i) => existing.texts?.[i] || text) };
  if (generated.matches) return { matches: generated.matches.map((id, i) => existing.matches?.[i] || id) };
  if (generated.children) return { children: generated.children.map(child =>
    existing.children?.find(item => item.id === child.id && item.choices.length) ?? child) };
  return generated;
}

/** The top page owns one serial queue shared by manual actions and chapter learning. */
export function createQuestionAnswerController(deps: Dependencies): ChapterAnswerController {
  const canPreview = deps.canPreview ?? deps.isEnabled;
  let state: QuestionAnswerState = {
    phase: 'idle', running: false, source: null, rows: [], followProgress: true,
    message: '打开测验、作业或考试后，点击开始答题。', reviewing: false,
  };
  let run: Run | undefined;
  let disposed = false;
  let sourcesRevision = 0;
  let previewRevision = 0;
  let previewTask: Promise<void> | undefined;
  let previewRequested = false;
  let autoPreviewTimer: ReturnType<typeof setTimeout> | undefined;
  let previewRetryTimer: ReturnType<typeof setTimeout> | undefined;
  let previewRetries = 0;
  const clearAutoTimers = () => {
    if (autoPreviewTimer !== undefined) { clearTimeout(autoPreviewTimer); autoPreviewTimer = undefined; }
    if (previewRetryTimer !== undefined) { clearTimeout(previewRetryTimer); previewRetryTimer = undefined; }
  };
  const scheduleAutoPreview = (delayMs = 300) => {
    if (disposed || run || !canPreview()) return;
    if (autoPreviewTimer !== undefined) clearTimeout(autoPreviewTimer);
    autoPreviewTimer = setTimeout(() => {
      autoPreviewTimer = undefined;
      if (!disposed && !run && canPreview()) requestPreview(false);
    }, delayMs);
  };
  const listeners = new Set<(state: QuestionAnswerState) => void>();
  const getState = (): QuestionAnswerState => structuredClone(state);
  const emit = (update: Partial<QuestionAnswerState>) => {
    if (disposed) return;
    state = { ...state, ...update };
    for (const listener of listeners) listener(getState());
  };
  const check = (current: Run) => {
    if (disposed || run !== current || current.abort.signal.aborted || !deps.isEnabled()) throw cancelled();
  };
  const updateRow = (id: string, patch: Partial<AnswerRow>) => emit({ rows: state.rows.map(row => row.id === id ? { ...row, ...patch } : row) });
  function publishScope(scope: AnswerFrameSnapshot[]): AnswerRow[] {
    const previous = new Map(state.rows.map(row => [row.id, row]));
    const rows: AnswerRow[] = [];
    const papers: AnswerPaper[] = scope.map(frame => {
      const { snapshot } = frame;
      const rowIds = snapshot.questions.map(question => {
        const target: QuestionTarget = { frameId: frame.frameId, documentId: frame.documentId, documentKey: snapshot.documentKey, scopeKey: snapshot.scopeKey, question };
        const id = rowId(target);
        const old = previous.get(id);
        const retained = old?.target.question.fingerprint === question.fingerprint ? old : undefined;
        rows.push({ id, target, phase: retained?.phase ?? (question.supported ? 'pending' : 'unsupported'),
          message: retained?.message ?? (question.supported ? '等待处理' : question.reason || '当前题型暂不支持。'),
          text: retained?.text ?? '', source: retained?.source, tags: retained?.tags,
          currentAnswer: retained?.currentAnswer, blankSaves: snapshot.complete ? undefined : retained?.blankSaves,
          readOnly: snapshot.complete || !question.supported,
          review: snapshot.complete ? undefined : retained?.review });
        return id;
      });
      return { id: `${frame.frameId}:${frame.documentId ?? ''}:${snapshot.documentKey}:${snapshot.scopeKey}`,
        frameId: frame.frameId, documentId: frame.documentId, documentKey: snapshot.documentKey, scopeKey: snapshot.scopeKey,
        scene: snapshot.scene, allLoaded: snapshot.allLoaded, complete: snapshot.complete, rowIds,
        ...(snapshot.pagination ? { pagination: snapshot.pagination } : {}) };
    });
    const samePaper = JSON.stringify([state.papers?.map(paper => [paper.id, paper.rowIds]), state.rows.map(row => row.target.question.fingerprint)])
      === JSON.stringify([papers.map(paper => [paper.id, paper.rowIds]), rows.map(row => row.target.question.fingerprint)]);
    emit({ rows, papers, previewStale: false, selectedId: rows.some(row => row.id === state.selectedId) ? state.selectedId : rows[0]?.id,
      activeId: samePaper && rows.some(row => row.id === state.activeId) ? state.activeId : undefined,
      followProgress: samePaper ? state.followProgress : true,
      completion: samePaper ? state.completion : undefined });
    return rows;
  }
  function updateControl(row: AnswerRow, control: AnswerControlSnapshot, preservePhase = false): void {
    const completed = state.papers?.some(paper => paper.complete && paper.rowIds.includes(row.id));
    const readOnly = Boolean(completed || !control.ready);
    const retained = state.rows.find(item => item.id === row.id);
    const stillFilled = retained?.phase === 'filled' && JSON.stringify(retained.currentAnswer) === JSON.stringify(control.answer);
    const answerChanged = retained?.currentAnswer !== undefined && !sameApplicableAnswer(retained.currentAnswer, control.answer);
    if (answerChanged && state.completion === 'saved') emit({ completion: 'unconfirmed' });
    updateRow(row.id, { currentAnswer: control.answer, readOnly,
      blankSaves: answerChanged || readOnly ? undefined : retained?.blankSaves,
      review: answerChanged || !control.ready || completed ? undefined : retained?.review,
      ...(!preservePhase ? { phase: control.hasContent ? (stillFilled ? 'filled' : control.complete ? 'existing' : 'needs-review')
        : !row.target.question.supported ? 'unsupported' : 'pending',
      message: completed ? '平台已完成，本页仅供阅览。' : readOnly ? control.error || '当前题目只可阅览。'
        : control.hasContent ? control.complete ? '保留页面已有答案。' : '页面已有部分答案，请检查。' : '尚未填写。' } : {}) });
  }
  async function readPreviewRows(rows: AnswerRow[], signal: AbortSignal, valid: () => boolean): Promise<void> {
    for (const row of rows) {
      if (!valid()) return;
      try {
        const result = await deps.runtime.page(row.target, { action: 'read', ...identity(row.target) }, signal);
        if (!valid()) return;
        if (!result.ok || !result.control) throw new Error(result.error || '无法读取页面答案。');
        updateControl(row, result.control);
      } catch (error) {
        if (!valid()) return;
        updateRow(row.id, { readOnly: true, currentAnswer: undefined, blankSaves: undefined, message: error instanceof Error ? error.message : '无法读取页面答案，请刷新阅览。' });
      }
    }
  }
  async function readPreview(revision: number): Promise<void> {
    // Aborting a transport read cancels the shared page queue. Ignore stale preview replies instead.
    const signal = new AbortController().signal;
    const valid = () => !disposed && !run && canPreview() && revision === previewRevision;
    emit({ previewing: true });
    try {
      const frames = await deps.runtime.scan(signal);
      if (!valid()) return;
      const scope = frames.filter(frame => frame.snapshot.scene !== 'unsupported');
      const rows = publishScope(scope);
      await readPreviewRows(rows, signal, valid);
      if (!valid()) return;
      const controlsWaiting = rows.some(row => {
        const reason = row.target.question.reason ?? '';
        return reason === '文本答题控件未就绪或结构暂不支持。'
          || reason === '编程编辑器尚未就绪，请稍候重新读取。'
          || (row.target.question.textRecognition?.status === 'pending' && reason === '正在准备本页加密文字，请稍候重新读取。');
      });
      if ((!rows.length || controlsWaiting) && previewRetries < 3) {
        previewRetries += 1;
        emit({ message: controlsWaiting ? '答题控件正在初始化，即将自动重试读取…' : '未识别到已加载题目，即将自动重试读取…' });
        if (previewRetryTimer !== undefined) clearTimeout(previewRetryTimer);
        previewRetryTimer = setTimeout(() => {
          previewRetryTimer = undefined;
          if (!disposed && !run && canPreview()) requestPreview(true);
        }, 600);
        return;
      }
      previewRetries = 0;
      emit({ message: rows.length ? `已读取当前加载的 ${rows.length} 题，可先阅览再开始答题。` : '未识别到已加载题目，请进入测验或作业后刷新阅览。' });
      if (deps.autoNextRun && scope.length === 1 && scope[0].snapshot.scene === 'exam' && scope[0].snapshot.pagination && rows.length && deps.isEnabled()) {
        const pagination = scope[0].snapshot.pagination;
        const pending = await deps.autoNextRun.peek().catch(() => null);
        if (!valid() || !pending) return;
        const sources = state.sources ?? await refreshSources();
        if (!valid()) return;
        if (pending.examKey === pagination.examKey && pagination.index !== pending.fromIndex && sources?.autoNextQuestion === true && !scope[0].snapshot.complete) {
          await deps.autoNextRun.clear().catch(() => {});
          if (!valid()) return;
          queueMicrotask(() => { if (!disposed && !run && deps.isEnabled()) launch(); });
          return;
        }
        await deps.autoNextRun.clear().catch(() => {});
      }
    } catch (error) {
      if (valid()) emit({ rows: state.rows.map(row => ({ ...row, readOnly: true })), message: error instanceof Error ? error.message : '题目阅览失败，请刷新。' });
    } finally { if (valid()) emit({ previewing: false }); }
  }
  function requestPreview(isRetry: boolean): void {
    if (disposed || run || !canPreview()) return;
    if (!isRetry) { clearAutoTimers(); previewRetries = 0; }
    ++previewRevision;
    previewRequested = true;
    emit({ previewing: true });
    if (previewTask) return;
    const task = (async () => {
      while (previewRequested && !disposed && !run && canPreview()) {
        previewRequested = false;
        await readPreview(previewRevision);
      }
    })();
    previewTask = task;
    void task.finally(() => {
      if (previewTask !== task) return;
      previewTask = undefined;
      if (!disposed && !run) emit({ previewing: false });
    });
  }
  function preview(): void { requestPreview(false); }
  async function refreshSources(): Promise<AnswerSourcesStatus | undefined> {
    if (disposed) return;
    const revision = ++sourcesRevision;
    emit({ sources: undefined, sourcesError: undefined });
    try {
      const sources = await deps.getSources();
      if (disposed || revision !== sourcesRevision) return;
      emit({ sources, source: sources.selection });
      return sources;
    } catch {
      if (!disposed && revision === sourcesRevision) emit({ sourcesError: '无法读取答题来源配置，请点击“重新检查”；若仍失败，请重新加载扩展并刷新页面。' });
      return;
    }
  }
  const page = async (current: Run, target: QuestionTarget, command: AnswerPageCommand, signal = current.abort.signal) => {
    check(current);
    signal.throwIfAborted();
    const result = await deps.runtime.page(target, command, signal);
    check(current);
    signal.throwIfAborted();
    if (!result.ok) {
      const message = result.error || '题目页面操作失败。';
      if (command.action === 'finish' && !result.finishUnconfirmed) throw new NativeFinishRejected(message);
      throw new Error(message);
    }
    return result;
  };
  const read = async (current: Run, target: QuestionTarget, signal?: AbortSignal): Promise<AnswerControlSnapshot> => {
    const response = await page(current, target, { action: 'read', ...identity(target) }, signal);
    if (!response.control) throw new Error('无法读取本题填写状态。');
    return response.control;
  };

  async function generateForRow(current: Run, row: AnswerRow, before: AnswerControlSnapshot): Promise<AnswerResult> {
    const { target } = row;
    const { question } = target;
    current.sources ??= await refreshSources();
    check(current);
    const sources = current.sources;
    if (!sources) throw new Error(state.sourcesError || '无法读取答题来源，请重新检查。');
    const source = sources.selection;
    if (!source) throw new Error('请先选择答题来源。');
    const unresolved = (message: string): AnswerResult => ({ status: 'no-answer', source: source === 'bank' ? 'bank' : 'ai', text: '', message });
    const tryForce = Boolean(current.forceAi || (current.chapter && !current.skipUnknown));
    let bestEffort = Boolean(current.forceAi || (tryForce && (!before.ready || question.textRecognition || !question.supported)));
    const aiPlan = planAnswerSource('ai', sources);
    const regular = planAnswerSource(source, sources, Boolean(question.textRecognition), question.kind === 'program');
    if (!bestEffort && !regular.first) {
      if (question.textRecognition || question.kind === 'program') return unresolved(regular.message);
      throw new Error(regular.message);
    }
    if (current.forceAi && source === 'bank') return unresolved('仅言溪模式下请先切换到允许 AI 的答题来源。');
    const prepared: PreparedQuestion = { question, images: [], suggestionTitle: '', suggestionOptions: '' };
    let input = prepared;
    if (question.images.length) {
      const aiWithoutImages = regular.first === 'ai' && sources.ai.supportsImages !== true;
      if (aiWithoutImages && !tryForce) {
        return unresolved('本题含图片，当前模型未开启图片输入，未交给 AI 作答。如模型支持识图，请在「API 设置 → 高级选项与数据说明」中开启「此模型支持图片输入」。');
      }
      try {
        const response = await page(current, target, { action: 'images', ...identity(target), ...(tryForce ? { force: true } : {}) });
        if (!response.prepared) throw new Error('图片未能完整读取。');
        input = response.prepared;
      } catch (error) {
        const live = await read(current, target);
        if (live.ready !== before.ready || live.version !== before.version) throw new Error('图片读取期间题目或已有答案发生变化，请核对。', { cause: error });
        if (!tryForce || source === 'bank') return unresolved(error instanceof Error ? error.message : '题目图片未能读取。');
        input = { ...prepared, omittedImages: question.images.map((_, i) => i + 1) };
      }
      if (input.omittedImages?.length) {
        if (!tryForce || source === 'bank') return unresolved('本题部分配图未能完整读取，未交给当前来源猜答。');
        bestEffort = true;
      } else if (aiWithoutImages) {
        bestEffort = true;
      }
    }
    const bypassCache = Boolean(current.onlyId || current.replace);
    const request = (mode: AnswerGenerationMode) => deps.generate(input, source, current.abort.signal,
      text => { if (run === current && !current.abort.signal.aborted) updateRow(row.id, { text }); },
      message => { if (run === current && !current.abort.signal.aborted) updateRow(row.id, { message }); }, mode, bypassCache);
    const lookup = bestEffort && !current.forceAi && source !== 'ai' && sources.bank.configured
      && question.kind !== 'program' && question.stem.trim() && !input.omittedImages?.length;
    if (!bestEffort || lookup) {
      const result = await request(lookup ? 'bank-lookup' : 'generate');
      check(current);
      if (result.status === 'answer' || !tryForce || source === 'bank' || !aiPlan.first) return result;
    }
    if (source === 'bank') return unresolved('仅言溪无法匹配此题，可手填或切换到允许 AI 的来源。');
    if (!aiPlan.first) return unresolved(aiPlan.message);
    updateRow(row.id, { message: '正在根据现有题面进行 AI 强答…' });
    const result = await request('force-ai');
    return { ...result, tags: [...(result.tags ?? []), { text: 'AI 强答' }] };
  }

  async function answerOne(current: Run, row: AnswerRow): Promise<void> {
    check(current);
    const startedAt = Date.now();
    const { target } = row;
    const { question } = target;
    const tryForce = Boolean(current.forceAi || (current.chapter && !current.skipUnknown));
    if (!question.supported && !question.forceWritable && !tryForce && (!current.chapter || current.policy === 'stay')) {
      updateRow(row.id, { phase: 'unsupported', message: question.reason || '当前题目结构暂不支持。' }); return;
    }
    const before = await read(current, target);
    updateControl(row, before, true);
    current.checkedVersions?.set(row.id, before.version);
    if (before.ready && before.complete && before.hasContent && !current.replace) {
      updateRow(row.id, { phase: 'existing', message: '保留已有答案。' });
      return;
    }
    if (!tryForce && (!question.supported || !before.ready || (current.chapter && question.textRecognition))) {
      updateRow(row.id, { phase: 'unsupported', message: question.reason || before.error || '本题含未识别文字，已跳过。' }); return;
    }
    const fillMissing = Boolean(before.hasContent && !before.hasRichContent && (current.chapter || current.forceAi) && before.ready
      && (before.answer.texts || before.answer.matches || before.answer.children));
    const preservePartial = before.hasContent && !current.replace && !fillMissing;
    if (preservePartial && !tryForce) {
      updateRow(row.id, { phase: 'needs-review', message: '本题已有部分答案，保留原内容，请核对。' }); return;
    }
    updateRow(row.id, { phase: 'querying', message: '正在获取答案…', text: '', source: undefined, tags: undefined });
    let monitoring = false;
    let watching = true;
    let changed: Error | undefined;
    const watch = setInterval(() => {
      if (!watching || monitoring || current.abort.signal.aborted || run !== current) return;
      monitoring = true;
      void read(current, target).then(snapshot => {
        if (!watching) return;
        if (snapshot.ready !== before.ready || snapshot.version !== before.version) { updateControl(row, snapshot, true); throw new Error('题目或已有答案已变化，已暂停，未覆盖你的修改。'); }
      }).catch(error => {
        if (watching && !current.abort.signal.aborted && run === current) {
          changed = error instanceof Error ? error : new Error('题目已变化。');
          current.abort.abort(); deps.runtime.cancel();
        }
      }).finally(() => { monitoring = false; });
    }, deps.watchInterval ?? 800);
    try {
      let result: AnswerResult;
      if (current.imported) {
        const imported = current.imported.get(row.id);
        const answer = imported && normalizeAnswer(target.question, imported.answer);
        if (!answer) throw new Error('导入答案未通过题型与选项核对，未填写。');
        result = { status: 'answer', source: current.importSource ?? 'import', text: JSON.stringify(answer), answer };
      } else {
        result = await generateForRow(current, row, before);
      }
      check(current);
      updateRow(row.id, { text: result.text, source: result.source, tags: result.tags });
      if (result.status !== 'answer' || !result.answer || !before.ready || preservePartial) {
        updateRow(row.id, { phase: 'needs-review', message: result.message || (preservePartial ? '已有手填内容，请参照生成的答案补全。' : '没有可可靠填写的答案，请手动处理。') });
        return;
      }
      await deps.waitBeforeFill?.(startedAt, current.abort.signal, message => updateRow(row.id, { message }));
      check(current);
      const live = await read(current, target);
      updateControl(row, live, true);
      if (!live.ready || live.version !== before.version) throw new Error('生成期间题目或已有答案发生变化，未覆盖。');
      // Stop polling before our own mutation; the page adapter performs the final compare-and-write.
      watching = false;
      clearInterval(watch);
      const autoSaveBlanks = question.kind === 'completion' && current.sources?.autoSaveBlanks === true
        && state.papers?.some(paper => (paper.scene === 'exam' || paper.scene === 'homework') && paper.rowIds.includes(row.id));
      const written = await page(current, target, {
        action: 'write', ...identity(target), expectedVersion: before.version, answer: fillMissing ? keepExistingFields(before.answer, result.answer) : result.answer,
        ...(autoSaveBlanks ? { autoSaveBlanks: true } : {}),
        replace: Boolean(current.replace || fillMissing), ...(tryForce && question.forceWritable ? { force: true } : {}),
      });
      if (!written.control?.complete) throw new Error('填写后的状态未通过核对，请检查本题。');
      current.checkedVersions?.set(row.id, written.control.version);
      updateRow(row.id, {
        phase: 'filled', currentAnswer: written.control.answer, readOnly: false, blankSaves: written.blankSaves,
        ...(!sameApplicableAnswer(before.answer, written.control.answer) ? { review: undefined } : {}),
        message: written.warning ? `已填写并核对。${written.warning}` : result.message ? `已填写并核对。${result.message}` : '已填写并核对。',
      });
    } catch (error) {
      throw changed ?? error;
    } finally { watching = false; clearInterval(watch); }
  }

  async function executeReview(current: Run): Promise<void> {
    if (run) throw new Error('当前已有答题任务，请先暂停。');
    if (state.sourceSaving) throw new Error('正在保存答题设置，请稍后继续。');
    if (!deps.isEnabled()) throw new Error('请先开启批量答题功能。');
    const review = deps.review;
    if (!review) throw new Error('当前版本尚未接入整卷复检服务。');
    ++previewRevision;
    previewRequested = false;
    run = current;
    emit({
      running: true, reviewing: true, previewing: false, followProgress: true, completion: undefined,
      phase: 'scanning', message: '正在重新读取整卷和当前答案…', reviewProgress: '正在重新读取整卷…',
      reviewError: undefined, rows: state.rows.map(row => ({ ...row, review: undefined })),
    });
    try {
      await previewTask;
      check(current);
      const frames = await deps.runtime.scan(current.abort.signal);
      check(current);
      const scope = frames.filter(frame => frame.snapshot.scene !== 'unsupported');
      if (scope.length !== 1) throw new Error(scope.length ? '当前页面包含多个题目范围，无法进行单一整卷复检。' : '未读取到可复检的整卷题目。');
      const frame = scope[0];
      if (!frame.snapshot.allLoaded) {
        const saveLabel = frame.snapshot.scene === 'chapter-test' ? '保存' : '暂时保存';
        const reloadHint = frame.snapshot.scene === 'zjooc-test' ? '请等题目加载完成后刷新阅览。' : `请先在页面点「${saveLabel}」再刷新阅览。`;
        throw new Error(`尚未核实整卷题量或页面仍有分页，不能发送整卷复检。${reloadHint}`);
      }
      if (frame.snapshot.complete) throw new Error('平台已显示本卷完成，不能再编辑复检；请核对页面状态。');
      const rows = publishScope([frame]);
      if (!rows.length) throw new Error('整卷没有可复检题目。');
      const unsupported = rows.filter(row => !row.target.question.supported);
      if (unsupported.length) throw new Error(`仍有 ${unsupported.length} 道题不支持复检：第 ${unsupported.map(row => row.target.question.number).join('、')} 题。`);
      if (rows.some(row => row.target.question.textRecognition?.status === 'pending')) throw new Error('仍有题目文字正在识别，请稍候刷新阅览后再复检。');

      const sources = await refreshSources();
      check(current);
      if (!sources) throw new Error(state.sourcesError || '无法读取 AI 复检配置。');
      if (!sources.ai.enabled) throw new Error('AI 作答功能未启用，不能进行整卷复检。');
      if (!sources.ai.configured || !sources.ai.authorized) throw new Error('尚未配置并授权 AI 接口，不能进行整卷复检。');
      if (rows.some(row => row.target.question.images.length) && sources.ai.supportsImages !== true) {
        throw new Error('整卷含图片题，当前模型未开启图片输入；如模型支持识图，请在「API 设置 → 高级选项与数据说明」中开启「此模型支持图片输入」。');
      }

      emit({ phase: 'running', message: '正在从页面重新核对全部答案；未完成时不会发送复检。', reviewProgress: `正在核对页面答案 0/${rows.length}` });
      const baseline = new Map<string, ApplicableAnswer>();
      for (const [index, row] of rows.entries()) {
        check(current);
        emit({ reviewProgress: `正在核对页面答案 ${index + 1}/${rows.length}` });
        const control = await read(current, row.target);
        updateControl(row, control, true);
        if (!control.ready) throw new Error(`第 ${row.target.question.number} 题答题控件未就绪：${control.error || '请检查页面。'}`);
        if (!control.complete || !isCompleteApplicableAnswer(row.target.question, control.answer)) {
          throw new Error(`仍有题目未完整作答：第 ${row.target.question.number} 题。请完成整卷后重试。`);
        }
        baseline.set(row.id, structuredClone(control.answer));
      }

      const items: QuestionReviewRequest['items'] = [];
      for (const [index, row] of rows.entries()) {
        check(current);
        let images: string[] = [];
        if (row.target.question.images.length) {
          emit({ reviewProgress: `正在读取图片 ${index + 1}/${rows.length}` });
          const prepared = (await page(current, row.target, { action: 'images', ...identity(row.target) })).prepared;
          if (!prepared || prepared.images.length !== row.target.question.images.length) {
            throw new Error(`第 ${row.target.question.number} 题图片未能完整读取，整卷未发送复检。`);
          }
          images = prepared.images;
        }
        const currentAnswer = baseline.get(row.id)!;
        items.push({
          questionId: `q-${index + 1}`,
          question: createReviewQuestion(row.target.question),
          currentAnswer: structuredClone(currentAnswer),
          images,
        });
      }

      const request: QuestionReviewRequest = { batchId: crypto.randomUUID(), items };
      emit({ reviewProgress: `正在将 ${rows.length} 道题一次性发送给 AI 复检…`, message: '整卷复检请求中；可随时停止。' });
      const result = await review(request, current.abort.signal, text => {
        if (run === current && !current.abort.signal.aborted) emit({ reviewProgress: `正在接收 AI 复检结果…（${text.length} 字符）` });
      }, text => {
        if (run === current && !current.abort.signal.aborted) emit({ reviewProgress: text });
      });
      check(current);

      // A model call can take minutes. Re-read every answer before publishing any finding.
      for (const [index, row] of rows.entries()) {
        emit({ reviewProgress: `正在确认页面答案未变化 ${index + 1}/${rows.length}` });
        const control = await read(current, row.target);
        updateControl(row, control, true);
        const before = baseline.get(row.id)!;
        if (!control.ready || !control.complete || !sameApplicableAnswer(control.answer, before)) {
          throw new Error('复检期间页面答案已变化，整卷结果已丢弃；请确认后重新复检。');
        }
      }
      check(current);
      const outcomes = new Map(result.items.map(item => [item.questionId, item]));
      const rowIds = new Map(rows.map((row, index) => [row.id, `q-${index + 1}`]));
      const suspect = result.items.filter(item => item.status === 'suspect').length;
      const uncertain = result.items.filter(item => item.status === 'uncertain').length;
      emit({
        rows: state.rows.map(row => {
          const outcome = outcomes.get(rowIds.get(row.id) ?? '');
          if (!outcome || outcome.status === 'pass') return { ...row, review: undefined };
          if (outcome.status === 'suspect') return {
            ...row,
            review: { status: 'suspect', suggestedAnswer: outcome.suggestedAnswer, reason: outcome.reason! },
          };
          return { ...row, review: { status: 'uncertain', reason: outcome.reason! } };
        }),
        phase: 'complete', message: suspect || uncertain
          ? `AI 整卷复检完成：${suspect} 道疑似错误，${uncertain} 道需人工确认。页面答案未被修改。`
          : 'AI 整卷复检完成：未发现需要标记的题目。页面答案未被修改。',
        reviewProgress: `已复检 ${rows.length} 题`, reviewError: undefined,
      });
    } catch (error) {
      const message = current.invalidated ? '题目页面已更换，请重新读取题目。' : error instanceof Error ? error.message : '整卷复检失败，请检查页面。';
      emit({
        phase: current.abort.signal.aborted ? 'paused' : 'error',
        message,
        reviewProgress: undefined,
        reviewError: current.abort.signal.aborted ? undefined : message,
        rows: state.rows.map(row => ({ ...row, review: undefined })),
      });
    } finally {
      if (run === current) {
        run = undefined;
        current.abort.abort();
        deps.runtime.cancel();
        emit({ running: false, reviewing: false });
      }
    }
  }

  async function inspectScope(current: Run): Promise<AnswerFrameSnapshot[]> {
    const chapter = current.chapter;
    if (!chapter) {
      const frames = await deps.runtime.scan(current.abort.signal);
      check(current);
      return frames.filter(frame => frame.snapshot.scene !== 'unsupported');
    }

    const deadline = current.chapterReadyDeadline ?? Date.now() + 30000;
    const timeout = AbortSignal.timeout(Math.max(0, deadline - Date.now()));
    const signal = AbortSignal.any([current.abort.signal, timeout]);
    let waitMessage = '章节测验框架尚未就绪，请等页面加载后再继续。';
    try {
      while (Date.now() < deadline) {
        const revision = current.chapterDiscoveryRevision;
        const frames = await deps.runtime.scan(signal);
        check(current);
        signal.throwIfAborted();
        if (current.chapterDiscoveryRevision === revision) {
          const target = frames.find(frame => frame.frameId === chapter.frameId);
          if (target && target.documentId !== chapter.documentId) throw new ChapterTestFrameChanged('章节测验框架已更换，请重新扫描。');
          if (target?.snapshot.scene === 'chapter-test') {
            const { complete, questions } = target.snapshot;
            if (complete) return [target];
            const loading = questions.some(question => (!question.stem && !question.images.length && !question.options.length
              && !question.fields.length && !question.children.length && !question.program)
              || question.reason === '编程编辑器尚未就绪，请稍候重新读取。'
              || (question.textRecognition?.status === 'pending' && question.reason === '正在准备本页加密文字，请稍候重新读取。'));
            if (questions.length > 0 && !loading && !target.snapshot.loadingQuestions) return [target];
            waitMessage = '章节测验题目尚未加载完成，请等题目显示后再继续。';
          }
        }
        if (state.message !== '正在等待章节测验题目加载…') emit({ message: '正在等待章节测验题目加载…' });
        await abortableDelay(Math.min(300, Math.max(0, deadline - Date.now())), signal);
      }
    } catch (error) {
      check(current);
      if (!timeout.aborted) throw error;
    }
    throw new Error(waitMessage);
  }

  async function verifyReloadedDraft(current: Run, original: AnswerFrameSnapshot, expected: FinishQuestion[], acknowledged = false): Promise<boolean> {
    const { chapter, findReloadedQuiz } = current;
    if (!chapter?.documentId || !findReloadedQuiz) return acknowledged;
    const timeout = AbortSignal.timeout(8000);
    const signal = AbortSignal.any([current.abort.signal, timeout]);
    const questions = new Map(expected.map(item => [item.key, item]));
    emit({ message: '正在核对测验重载后恢复的草稿…' });
    try {
      while (!signal.aborted) {
        const replacement = await findReloadedQuiz(signal);
        signal.throwIfAborted();
        check(current);
        if (replacement) {
          if (!replacement.documentId || replacement.documentId === chapter.documentId || replacement.key !== chapter.key
            || replacement.jobId !== chapter.jobId || replacement.type !== 'chapter-test') return false;
          const frames = await deps.runtime.scan(signal);
          signal.throwIfAborted();
          const live = frames.find(frame => frame.frameId === replacement.frameId && frame.documentId === replacement.documentId);
          if (live?.snapshot.scene === 'chapter-test' && live.snapshot.questions.length) {
            const { snapshot } = live;
            if (snapshot.complete || snapshot.documentKey === original.snapshot.documentKey || snapshot.scopeKey !== original.snapshot.scopeKey) return false;
            if (snapshot.allLoaded && snapshot.questions.length !== questions.size) return false;
            if (snapshot.questions.length === questions.size) {
              const keys = new Set(snapshot.questions.map(question => question.key));
              if (keys.size !== questions.size || snapshot.questions.some(question => questions.get(question.key)?.fingerprint !== question.fingerprint)) return false;
              for (const question of snapshot.questions) {
                const control = await read(current, { frameId: live.frameId, documentId: live.documentId,
                  documentKey: snapshot.documentKey, scopeKey: snapshot.scopeKey, question }, signal);
                if ((!acknowledged && !control.ready) || control.version !== questions.get(question.key)?.version) return false;
              }
              return true;
            }
          }
        }
        await abortableDelay(250, signal);
      }
    } catch (error) {
      check(current);
      if (timeout.aborted) return acknowledged;
      throw error;
    }
    return acknowledged;
  }

  async function execute(current: Run): Promise<ChapterTestOutcome | undefined> {
    if (run) throw new Error('当前已有答题任务，请先暂停。');
    if (state.sourceSaving) throw new Error('正在保存答题设置，请稍后继续。');
    if (!deps.isEnabled()) throw new Error('请先开启批量答题功能。');
    ++previewRevision;
    previewRequested = false;
    run = current;
    current.checkedVersions = new Map();
    if (current.chapter) current.chapterDiscoveryRevision = 0;
    emit({
      running: true, reviewing: false, previewing: false, followProgress: true, completion: undefined,
      phase: 'scanning', message: '正在读取当前页面各题目框架…', reviewProgress: undefined, reviewError: undefined,
    });
    let activeId: string | undefined;
    try {
      // Let earlier transport reads (including their timeout cleanup) settle before any answer work.
      await previewTask;
      check(current);
      const scope = await inspectScope(current);
      current.chapterDiscoveryRevision = undefined;
      check(current);
      const previous = new Map(state.rows.map(row => [row.id, row]));
      const allRows = publishScope(scope);
      if (current.imported) {
        // An import uses the same local fill preferences but needs no configured provider.
        current.sources = await deps.getSources().catch(() => undefined);
        check(current);
        for (const [id, entry] of current.imported) {
          const live = allRows.find(row => row.id === id);
          if (!live || live.readOnly || live.target.question.fingerprint !== entry.target.question.fingerprint) {
            throw new Error('导入答案对应的题目已变化、完成或不在当前页面，请重新读取并匹配。');
          }
        }
      }
      if (scope.length && scope.every(frame => frame.snapshot.complete)) {
        await readPreviewRows(allRows, current.abort.signal, () => run === current && !current.abort.signal.aborted);
        check(current);
        emit({ phase: 'complete', message: '平台显示当前题目已完成，无需重新填写。' });
        return { status: 'acted', message: '章节测验已完成。' };
      }
      const rows = allRows.filter(row => !scope.find(frame => frame.frameId === row.target.frameId && frame.documentId === row.target.documentId)?.snapshot.complete);
      if (!rows.length) throw new Error('没有识别到可用题目子页面。请等待内容加载；未知页面模板暂不支持。');
      if (current.onlyId && !rows.some(row => row.id === current.onlyId && row.target.question.fingerprint === previous.get(row.id)?.target.question.fingerprint)) throw new Error('目标题目已变化，请重新开始读取。');
      const blockedChapter = scope.find(frame => frame.snapshot.scene === 'chapter-test' && frame.snapshot.reason
        && rows.some(row => row.target.frameId === frame.frameId && row.target.documentId === frame.documentId
          && (!current.onlyId || row.id === current.onlyId) && (!current.imported || current.imported.has(row.id))));
      if (blockedChapter?.snapshot.reason) throw new Error(blockedChapter.snapshot.reason);
      if (current.forceAi && !scope.some(frame => frame.snapshot.scene === 'chapter-test' && rows.some(row =>
        row.id === current.onlyId && row.target.frameId === frame.frameId && row.target.documentId === frame.documentId))) {
        throw new Error('AI 强答只用于当前章节测验的题目。');
      }
      if (!current.imported && !current.chapter && !current.forceAi) {
        const sources = await refreshSources();
        check(current);
        if (!sources) throw new Error(state.sourcesError || '答题来源配置已变化，请重新开始。');
        const programOnly = rows.every(row => row.target.question.kind === 'program');
        const regularPlan = planAnswerSource(state.source, sources, false, programOnly);
        const plan = regularPlan.first ? regularPlan : rows.some(row => row.target.question.supported && row.target.question.textRecognition)
          ? planAnswerSource(state.source, sources, true, programOnly) : regularPlan;
        if (!plan.first || !sources.selection) {
          await readPreviewRows(allRows, current.abort.signal, () => run === current && !current.abort.signal.aborted);
          check(current);
          throw new Error(plan.message);
        }
        current.sources = sources;
      }
      emit({ phase: 'running', message: current.imported ? '正在填写已核对的导入答案；已有内容默认保留。' : '正在逐题获取并填写答案；可随时暂停。' });
      for (const row of rows) {
        if ((current.onlyId && row.id !== current.onlyId) || (current.imported && !current.imported.has(row.id))) {
          const old = previous.get(row.id);
          if (old?.target.question.fingerprint === row.target.question.fingerprint) updateRow(row.id, old);
          continue;
        }
        check(current); activeId = row.id;
        emit({ activeId: row.id, ...(state.followProgress ? { selectedId: row.id } : {}) });
        await answerOne(current, row);
        activeId = undefined;
      }
      check(current);
      if (!current.chapter) {
        const singleExamFrame = scope.length === 1 && scope[0].snapshot.scene === 'exam' && scope[0].snapshot.pagination ? scope[0] : undefined;
        const canAutoNext = Boolean(
          singleExamFrame && !current.onlyId && !current.imported && !current.forceAi
          && current.sources?.autoNextQuestion === true && deps.autoNextRun,
        );
        if (canAutoNext && singleExamFrame?.snapshot.pagination) {
          const pagination = singleExamFrame.snapshot.pagination;
          const allReady = rows.length > 0 && rows.every(row => {
            const live = state.rows.find(item => item.id === row.id);
            return live?.phase === 'filled' || live?.phase === 'existing';
          });
          if (!allReady) {
            await deps.autoNextRun?.clear().catch(() => {});
            emit({ phase: 'complete', message: '本题未完全填好或需要人工核对，已停止自动下一题。' });
            return;
          }
          if (!pagination.hasNext) {
            await deps.autoNextRun?.clear().catch(() => {});
            emit({ phase: 'complete', message: '已到达最后一题（未找到“下一题”按钮），已停止自动翻页；请检查答案后手动交卷。' });
            return;
          }
          emit({ message: '本题已完成，即将自动点击“下一题”并继续答题…' });
          await deps.autoNextRun?.arm(pagination.examKey, pagination.index);
          try {
            await abortableDelay(600, current.abort.signal);
            check(current);
            const result = await page(current, rows[0].target, {
              action: 'next-question',
              documentKey: singleExamFrame.snapshot.documentKey,
              scopeKey: singleExamFrame.snapshot.scopeKey,
            });
            if (result.outcome !== 'navigated') throw new Error('未能触发“下一题”跳转，已停止自动翻页。');
            emit({ phase: 'complete', message: '已点击“下一题”，正在等待页面跳转并继续答题…' });
            return;
          } catch (error) {
            if (!current.preserveAutoNext) await deps.autoNextRun?.clear().catch(() => {});
            throw error;
          }
        }
        const blanks = state.rows.filter(row => row.phase === 'filled' && (!current.onlyId || current.onlyId === row.id)
          && (!current.imported || current.imported.has(row.id))).flatMap(row => row.blankSaves ?? []);
        const saved = blanks.filter(result => result.status === 'saved').length;
        const pending = blanks.length - saved;
        const message = scope.some(frame => frame.snapshot.scene === 'zjooc-test')
          ? '本轮填写结束，请核对答案，再在浙学页面手动提交。'
          : blanks.length ? `本轮填入 ${blanks.length} 空，平台已确认保存 ${saved} 空。${pending ? `另有 ${pending} 空请核对并手动保存。` : ''}请检查答案后自行提交。`
          : '本轮填写结束，请检查答案后自行保存或提交。';
        emit({ phase: 'complete', message });
        return;
      }
      if (current.policy === 'stay') {
        const needsReview = state.rows.some(row => row.phase !== 'filled' && row.phase !== 'existing');
        const message = needsReview ? '章节测验仍有未答或需检查的题目，请核对后手动保存或提交。' : '章节测验已填写，请检查后手动保存或提交。';
        emit({ phase: 'complete', message });
        return { status: 'attention', message };
      }
      const frame = scope[0];
      if (scope.length !== 1 || !frame) throw new Error('章节测验范围不唯一，无法自动保存或提交。');
      const expected: FinishQuestion[] = [];
      let hasDraftContent = false;
      let allReadable = true;
      let allAnswered = true;
      for (const row of state.rows) {
        const control = await read(current, row.target);
        updateControl(row, control, true);
        allReadable &&= control.ready;
        allAnswered &&= control.ready && control.complete;
        const checkedVersion = current.checkedVersions.get(row.id);
        if (checkedVersion !== undefined && control.version !== checkedVersion) throw new Error('填写后答案发生变化，已停留，请检查后自行保存或提交。');
        expected.push({ key: row.target.question.key, fingerprint: row.target.question.fingerprint, version: control.version });
        hasDraftContent ||= control.hasContent;
      }
      if (!allAnswered && !current.skipUnknown) throw new Error('仍有题目未能填好，请核对本题结果或手动补答后继续学习。');
      const saved = current.policy !== 'submit' || !allAnswered;
      if (!saved && (!frame.snapshot.allLoaded || !frame.snapshot.canSubmit)) throw new Error(strictSubmitIncomplete);
      if (saved && !frame.snapshot.canSave) throw new Error('当前页面没有已支持的保存入口，已停留避免丢失答案。');
      emit({ completion: saved ? 'saving' : 'submitting', message: saved ? '正在保存草稿并等待平台确认…' : '正在提交并等待平台确认…' });
      let confirmedAfterReload = false;
      try {
        const result = await page(current, rows[0].target, {
          action: 'finish', documentKey: frame.snapshot.documentKey, scopeKey: frame.snapshot.scopeKey,
          policy: saved ? 'save' : 'submit', expected,
        });
        if (result.outcome !== (saved ? 'saved' : 'submitted')) throw new Error('平台尚未确认操作成功，已停留检查。');
        confirmedAfterReload = result.confirmedAfterReload === true;
      } catch (error) {
        check(current);
        // A persisted draft can be read from a replacement document even if the old frame lost its reply.
        if (error instanceof NativeFinishRejected || !saved || !allReadable || !hasDraftContent || !(await verifyReloadedDraft(current, frame, expected))) throw error;
      }
      if (saved && confirmedAfterReload && !(await verifyReloadedDraft(current, frame, expected, true))) throw new Error('平台已提示暂存，但重载后的草稿和保存前不一致，请核对。');
      const message = saved ? '章节测验已保存、待提交，继续后续学习。' : '平台已确认测验提交，继续后续学习。';
      emit({ phase: 'complete', completion: saved ? 'saved' : 'submitted', message,
        ...(!saved ? { papers: state.papers?.map(paper => ({ ...paper, complete: true })),
          rows: state.rows.map(row => ({ ...row, readOnly: true })) } : {}) });
      return { status: 'acted', message, chapterIncomplete: saved };
    } catch (error) {
      const message = current.invalidated ? (state.completion === 'submitting' ? '提交结果未确认，请先核对平台提交状态，再继续章节学习。' : '题目页面已更换，请重新读取题目。')
        : error instanceof Error ? error.message : '答题失败，请检查页面。';
      const draftSaveUnconfirmed = state.completion === 'saving';
      if (draftSaveUnconfirmed || state.completion === 'submitting') emit({ completion: 'unconfirmed' });
      if (activeId) updateRow(activeId, { phase: current.abort.signal.aborted && message === '答题已暂停。' ? 'pending' : 'error', message });
      emit({ phase: current.abort.signal.aborted ? 'paused' : 'error', message });
      if (error instanceof ChapterTestFrameChanged) return { status: 'attention', message, frameChangedBeforeAnswer: true };
      if (current.chapter) return draftSaveUnconfirmed
        ? { status: 'attention', message: '暂时保存结果未确认，请先核对平台草稿，再继续章节学习。', draftSaveUnconfirmed: true }
        : { status: 'attention', message };
    } finally {
      if (run === current) { run = undefined; current.abort.abort(); deps.runtime.cancel(); emit({ running: false }); }
    }
  }
  const launch = (options: Partial<Run> = {}) => {
    if (run || state.sourceSaving) return;
    const current: Run = { ...options, abort: new AbortController() };
    const operation = current.kind === 'review' ? executeReview(current) : execute(current);
    void operation.catch(error => {
      const message = error instanceof Error ? error.message : '无法开始答题。';
      emit({
        phase: 'error', running: false, reviewing: false, message,
        ...(current.kind === 'review' ? { reviewError: message, reviewProgress: undefined } : {}),
      });
    });
  };
  const stop = (options?: { preserveAutoNext?: boolean }) => {
    const reviewing = run?.kind === 'review';
    clearAutoTimers();
    previewRetries = 0;
    ++previewRevision;
    previewRequested = false;
    if (!options?.preserveAutoNext) void deps.autoNextRun?.clear().catch(() => {});
    else if (run) run.preserveAutoNext = true;
    if (run) run.abort.abort();
    deps.runtime.cancel();
    emit({
      previewing: false, phase: 'paused', reviewing: false,
      message: reviewing ? '已停止整卷复检；页面答案未被修改。' : '已暂停；已填写内容保留。',
      ...(reviewing ? { reviewProgress: undefined, reviewError: undefined } : {}),
    });
  };
  const unsubscribeInvalidation = deps.runtime.subscribeInvalidation?.(() => {
    if (disposed) return;
    clearAutoTimers();
    previewRetries = 0;
    ++previewRevision;
    previewRequested = false;
    // Mounting a late iframe or question invalidates only the current read-only probe.
    if (run?.chapterDiscoveryRevision !== undefined) { run.chapterDiscoveryRevision += 1; return; }
    if (run) {
      run.invalidated = true;
      // A finish may reload the quiz. Keep its confirmation request alive until it settles.
      if (state.completion !== 'saving' && state.completion !== 'submitting') stop();
    }
    const autoRefresh = !run && canPreview();
    emit({
      rows: state.rows.map(row => ({ ...row, readOnly: true, review: undefined })),
      previewing: false, previewStale: true, reviewing: false, reviewProgress: undefined, reviewError: undefined,
      message: autoRefresh ? '检测到题目页面更新，正在自动重新读取…' : '题目页面已更换，请重新读取题目。',
    });
    if (autoRefresh) scheduleAutoPreview(300);
  });
  void refreshSources();
  return {
    getState,
    subscribe(listener) { listeners.add(listener); listener(getState()); return () => listeners.delete(listener); },
    start() { launch(); }, stop,
    preview,
    reviewAnswers() {
      if (!deps.review || disposed || run || state.sourceSaving) return;
      launch({ kind: 'review' });
    },
    async applyImportedAnswers(entries, source = 'import') {
      if (disposed || run || state.sourceSaving || state.previewing || state.previewStale) throw new Error('请先结束当前任务并重新读取题目，再填写导入答案。');
      if (!entries.length || entries.length > 300) throw new Error('请先解析并核对 1 至 300 条可匹配答案。');
      const imported = new Map<string, ImportedAnswer>();
      for (const entry of structuredClone(entries)) {
        const question = entry.target.question;
        const answer = normalizeAnswer(question, entry.answer);
        const id = rowId(entry.target);
        if (!answer || question.images.length || question.textRecognition || imported.has(id)) throw new Error('导入答案重复或不是完整纯文本题，未填写。');
        imported.set(id, { target: entry.target, answer });
      }
      await execute({ abort: new AbortController(), imported, importSource: source });
      if (state.phase !== 'complete') throw new Error(state.message);
    },
    selectQuestion(id) {
      if (disposed) return;
      const row = state.rows.find(item => item.id === id);
      if (!row) return;
      emit({ selectedId: id, followProgress: false });
      if (!state.previewStale) {
        void deps.runtime.page(row.target, { action: 'scroll', ...identity(row.target) }, new AbortController().signal).catch(() => undefined);
      }
    },
    followProgress() {
      if (disposed) return;
      emit({ followProgress: true, ...(!state.previewStale && state.rows.some(row => row.id === state.activeId) ? { selectedId: state.activeId } : {}) });
    },
    retry(id, replace = false) { if (state.rows.some(row => row.id === id)) launch({ onlyId: id, replace }); },
    forceAnswer(id) {
      if (state.previewStale || !state.papers?.some(paper => paper.scene === 'chapter-test' && !paper.complete && paper.rowIds.includes(id))) return;
      if (state.source === 'bank') { emit({ message: '仅言溪模式下请先切换到允许 AI 的答题来源。' }); return; }
      launch({ onlyId: id, forceAi: true });
    },
    setSource(source) {
      if (run || disposed || state.sourceSaving || !['prefer-bank', 'bank', 'ai'].includes(source)) return;
      const previous = state.source;
      ++sourcesRevision;
      emit({ source, sources: undefined, sourcesError: undefined, sourceSaving: true });
      void deps.saveSource(source).then(() => refreshSources()).catch(() => {
        emit({ source: previous, sources: undefined, sourcesError: '答题来源保存失败，请重新检查后再选择。' });
      }).finally(() => emit({ sourceSaving: false }));
    },
    setAutoSaveBlanks(enabled) {
      if (run || disposed || state.sourceSaving || !state.sources || !deps.isEnabled()) return;
      emit({ sourceSaving: true });
      void deps.setBlankAutoSave(enabled).then(() => refreshSources()).catch(() => {
        emit({ sourcesError: '填空题自动保存设置未能保存，请重新检查。' });
      }).finally(() => emit({ sourceSaving: false }));
    },
    setAutoNextQuestion(enabled) {
      if (run || disposed || state.sourceSaving || !state.sources || !deps.isEnabled() || !deps.setAutoNextQuestion) return;
      emit({ sourceSaving: true });
      if (!enabled) void deps.autoNextRun?.clear().catch(() => {});
      void deps.setAutoNextQuestion(enabled).then(() => refreshSources()).catch(() => {
        emit({ sourcesError: '单题模式自动下一题设置未能保存，请重新检查。' });
      }).finally(() => emit({ sourceSaving: false }));
    },
    setSessionCache(enabled) {
      if (run || disposed || state.sourceSaving || !state.sources || !deps.isEnabled() || !deps.setSessionCache) return;
      emit({ sourceSaving: true });
      void deps.setSessionCache(enabled).then(() => refreshSources()).catch(() => {
        emit({ sourcesError: '会话缓存设置未能保存，请重新检查。' });
      }).finally(() => emit({ sourceSaving: false }));
    },
    clearSessionCache() {
      if (run || disposed || state.sourceSaving || !deps.isEnabled() || !deps.clearSessionCache) return;
      emit({ sourceSaving: true });
      void deps.clearSessionCache().then(() => refreshSources()).catch(() => {
        emit({ sourcesError: '会话缓存清空失败，请重新检查。' });
      }).finally(() => emit({ sourceSaving: false }));
    },
    refreshSources() { if (!run && !disposed && !state.sourceSaving) void refreshSources(); },
    settingsChanged() {
      if (run) stop();
      else { ++previewRevision; previewRequested = false; emit({ previewing: false }); }
      if (!disposed && !state.sourceSaving) void refreshSources();
    },
    async runChapter(target, signal, policy, readyDeadline = Date.now() + 30000, findReloadedQuiz, skipUnknown = true) {
      if (run) return { status: 'attention', message: '答题面板已有任务，请结束后继续章节学习。' };
      const current: Run = { abort: new AbortController(), chapter: target, policy, chapterReadyDeadline: readyDeadline, findReloadedQuiz, skipUnknown };
      const abort = () => { current.abort.abort(); deps.runtime.cancel(); };
      if (signal.aborted) abort();
      signal.addEventListener('abort', abort, { once: true });
      try { return await execute(current) ?? { status: 'attention', message: '章节测验没有返回完成状态。' }; }
      catch (error) { return { status: 'attention', message: error instanceof Error ? error.message : '章节测验处理失败。' }; }
      finally { signal.removeEventListener('abort', abort); }
    },
    dispose() { unsubscribeInvalidation?.(); stop(); disposed = true; listeners.clear(); },
  };
}
