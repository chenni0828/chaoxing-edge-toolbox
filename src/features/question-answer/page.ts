import type { AnswerPageCommand, AnswerPageResult, ApplicableAnswer, QuestionIdentity } from './types';
import { chapterAction, inspectQuestionPage as inspectChaoxingQuestionPage, pageComplete, readSavedProgramCode, singleQuestionNextAction } from './adapters/chaoxing';
import { normalizeText, readQuestionControl, visible, type PageInspection, type QuestionEntry } from './adapters/shared';
import { inspectZjoocQuestionPage } from './adapters/zjooc';
import { readChapterPage } from '../chapter-study/adapters/chapter';
import { getDocumentPlatform } from '../../shared/sites';
import { normalizeAnswer } from './normalize';
import { prepareQuestionImages } from './images';
import { saveChangedBlanks } from './blank-save';
import { prepareQuestionFont } from '../question-font';
import { captureQuestionSnapshotMarkdown } from '../question-extract/snapshot';

const operations = new WeakMap<Document, AbortController>();

function inspectQuestionPage(win: Window): PageInspection {
  return getDocumentPlatform(win)?.id === 'zjooc' ? inspectZjoocQuestionPage(win) : inspectChaoxingQuestionPage(win);
}

function locate(win: Window, identity: QuestionIdentity, readOnly = false): { inspection: PageInspection; entry: QuestionEntry } {
  const inspection = inspectQuestionPage(win);
  if (inspection.snapshot.documentKey !== identity.documentKey || inspection.snapshot.scopeKey !== identity.scopeKey) throw new Error('试卷或页面已变化，请重新扫描。');
  if (!readOnly && inspection.snapshot.scene === 'chapter-test' && inspection.snapshot.reason) throw new Error(inspection.snapshot.reason);
  const matching = inspection.entries.filter(entry => entry.snapshot.key === identity.key && entry.snapshot.fingerprint === identity.fingerprint);
  if (matching.length !== 1 || (!readOnly && inspection.snapshot.complete)) throw new Error('题目已变化或已经完成，未处理旧题。');
  return { inspection, entry: matching[0] };
}
function assertActive(signal: AbortSignal): void {
  if (signal.aborted) throw new DOMException('答题操作已取消。', 'AbortError');
}
function dispatch(win: Window, element: Element): void {
  const EventType = (win as Window & typeof globalThis).Event;
  element.dispatchEvent(new EventType('input', { bubbles: true }));
  element.dispatchEvent(new EventType('change', { bubbles: true }));
}
function plainTextHtml(value: string): string {
  const escaped = value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  return `<p>${escaped.replace(/\r\n?/g, '\n').replace(/\n/g, '<br>')}</p>`;
}
function sameAnswer(left: ApplicableAnswer, right: ApplicableAnswer): boolean { return JSON.stringify(left) === JSON.stringify(right); }
function saveProgram(win: Window, entry: QuestionEntry): boolean {
  const save = (win as Window & { saveQuestion?: (questionId: string, id: string) => void }).saveQuestion;
  if (typeof save === 'function') {
    try { save(entry.sourceId, entry.sourceId); return true; } catch { /* Fall back to the native save control. */ }
  }
  const button = entry.root.querySelector<HTMLElement>('.saveButtonClass, [onclick*="saveQuestion"]');
  if (!button) return false;
  try { button.click(); return true; } catch { return false; }
}
async function waitForProgramSaved(win: Window, entry: QuestionEntry, code: string, signal: AbortSignal): Promise<boolean> {
  const deadline = Date.now() + 2500;
  while (Date.now() < deadline) {
    assertActive(signal);
    if (readSavedProgramCode(entry.root, entry.sourceId, entry.program?.languageId ?? '-1') === code) return true;
    await delay(win, signal);
  }
  return false;
}

async function write(win: Window, command: Extract<AnswerPageCommand, { action: 'write' }>, signal: AbortSignal): Promise<AnswerPageResult> {
  const { entry, inspection } = locate(win, command);
  let current = readQuestionControl(win, entry, inspection.snapshot.complete);
  if (!current.ready) throw new Error(current.error || '题目不可编辑。');
  if (current.version !== command.expectedVersion) throw new Error('答案已被修改，已保留你的编辑。');
  if (current.hasContent && !command.replace) throw new Error('题目已有答案，替换前需要明确授权。');
  const answer = normalizeAnswer(entry.snapshot, command.answer, command.force && inspection.snapshot.scene === 'chapter-test');
  if (!answer) throw new Error('答案无法完整且唯一地匹配当前题目，未执行填写。');
  const changedFields: number[] = [];
  function guard(): QuestionEntry {
    assertActive(signal);
    const { entry: live, inspection: page } = locate(win, command);
    const value = readQuestionControl(win, live, page.snapshot.complete);
    if (live.root !== entry.root || !value.ready || value.version !== current.version) throw new Error('题目或答案在填写期间变化，已停止后续填写。');
    return live;
  }
  async function mutate(action: () => void, expected: ApplicableAnswer): Promise<void> {
    guard();
    action();
    // Element UI applies Vue's radio-group changes after the native click event.
    if (inspection.snapshot.scene === 'zjooc-test') await Promise.resolve();
    assertActive(signal);
    const { entry: live, inspection: page } = locate(win, command);
    const value = readQuestionControl(win, live, page.snapshot.complete);
    if (live.root !== entry.root || !value.ready || !sameAnswer(value.answer, expected)) throw new Error('填写后的控件状态不一致，已停止；请检查页面上的部分填写结果。');
    current = value;
  }
  if (answer.choices) {
    const multiple = entry.snapshot.kind === 'multiple';
    for (const choice of entry.choices) {
      const selected = current.answer.choices?.includes(choice.option.id) ?? false;
      const wanted = answer.choices.includes(choice.option.id);
      if (selected === wanted || (!multiple && !wanted)) continue;
      const next = multiple ? entry.choices.filter(item => item.option.id === choice.option.id ? wanted : current.answer.choices?.includes(item.option.id)).map(item => item.option.id) : [choice.option.id];
      const looseLabel = command.force && choice.input && choice.element.tagName === 'LABEL'
        && (choice.element as HTMLLabelElement).control !== choice.input && !choice.element.hasAttribute('onclick');
      await mutate(() => (looseLabel ? choice.input! : choice.element).click(), { choices: next });
    }
  } else if (answer.texts) {
    for (let index = 0; index < entry.texts.length; index += 1) {
      const text = answer.texts[index];
      if (current.answer.texts?.[index] === normalizeText(text)) continue;
      const field = entry.texts[index];
      const next = [...current.answer.texts!]; next[index] = normalizeText(text);
      await mutate(() => {
        if (field.editor) {
          field.editor.fireEvent('savescene');
          field.editor.setContent(plainTextHtml(text), false);
          field.editor.sync?.();
          field.editor.fireEvent('contentchange');
          dispatch(win, field.editor.body!);
        } else if (field.editable) {
          field.element.textContent = text;
          dispatch(win, field.element);
        } else {
          const constructors = win as Window & typeof globalThis;
          const prototype = field.element.tagName === 'TEXTAREA' ? constructors.HTMLTextAreaElement.prototype : constructors.HTMLInputElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
          if (!setter) throw new Error('文本控件不支持可靠写入。');
          setter.call(field.element, text);
          dispatch(win, field.element);
        }
      }, { texts: next });
      changedFields.push(index);
    }
  } else if (answer.matches) {
    for (let index = 0; index < entry.matches.length; index += 1) {
      if (current.answer.matches?.[index] === answer.matches[index]) continue;
      const field = entry.matches[index];
      const option = field.options.find(item => item.option.id === answer.matches![index]);
      if (!option) throw new Error('连线答案不存在，已停止填写。');
      const next = [...current.answer.matches!]; next[index] = option.option.id;
      await mutate(() => {
        if (field.element.tagName === 'SELECT') {
          const prototype = (win as Window & typeof globalThis).HTMLSelectElement.prototype;
          Object.getOwnPropertyDescriptor(prototype, 'value')!.set!.call(field.element, option.value);
          dispatch(win, field.element);
          const text = field.element.parentElement?.querySelector('.chosen-single span');
          if (text) text.textContent = option.option.text;
        } else option.element.click();
      }, { matches: next });
    }
  } else if (answer.children) {
    for (const child of entry.children) {
      const wanted = answer.children.find(item => item.id === child.id)!.choices[0];
      if (current.answer.children?.find(item => item.id === child.id)?.choices[0] === wanted) continue;
      const choice = child.choices.find(item => item.option.id === wanted)!;
      const next = current.answer.children!.map(item => item.id === child.id ? { id: child.id, choices: [wanted] } : item);
      await mutate(() => choice.element.click(), { children: next });
    }
  } else if (answer.code !== undefined) {
    const code = answer.code;
    const editor = entry.program?.editor;
    if (!editor) throw new Error('编程编辑器未就绪，未写入代码。');
    if (code === entry.program?.template) throw new Error('生成的代码与页面初始模板相同，未写入；请重试本题。');
    await mutate(() => editor.setValue(code), { code });
  }
  guard();
  if (!sameAnswer(current.answer, answer) || !current.complete) throw new Error('答案回读不一致，未将该题标记为已填写。');
  if (entry.isBlank && changedFields.length && (inspection.snapshot.scene === 'exam' || inspection.snapshot.scene === 'homework') && !inspection.snapshot.pagination) {
    const blankSaves = await saveChangedBlanks(entry, changedFields, command.autoSaveBlanks === true, signal, guard);
    return { ok: true, control: current, blankSaves };
  }
  let warning: string | undefined;
  if (entry.snapshot.kind === 'program') {
    if (!saveProgram(win, entry)) warning = '未找到页面保存入口；请手动点击题目下方的“保存”后核对。';
    else if (!(await waitForProgramSaved(win, entry, answer.code ?? '', signal))) warning = '未确认平台保存；请点击题目下方的“保存”后核对。';
  }
  return { ok: true, control: current, ...(warning ? { warning } : {}) };
}

function delay(win: Window, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    assertActive(signal);
    const done = () => { signal.removeEventListener('abort', cancel); resolve(); };
    const timeout = win.setTimeout(done, 100);
    const cancel = () => { win.clearTimeout(timeout); reject(new DOMException('答题操作已取消。', 'AbortError')); };
    signal.addEventListener('abort', cancel, { once: true });
  });
}
type FinishCommand = Extract<AnswerPageCommand, { action: 'finish' }>;
type FinishFeedbackCommand = Extract<AnswerPageCommand, { action: 'finish-feedback' }>;
const finishTimeout = 6000;
const finishUnconfirmed = '未收到明确的保存／提交成功反馈，已暂停；请在页面核对结果后继续。';

function successMessages(doc: Document, quiz: boolean): Array<[Element, string]> {
  const shell = '#worktoast #toastcontent,#workpop #popcontent';
  const local = '.testTit_status,.layui-layer-content,.ui-dialog-content,[role=status],[role=alert]';
  return Array.from(doc.querySelectorAll(quiz ? `${shell},${local},#successTip` : shell))
    .filter(node => visible(node) && !node.closest('[data-cx-toolbox],#cx-toolbox-root'))
    .map(node => [node, normalizeText(node.textContent ?? '')]);
}

function freshSuccess(messages: Array<[Element, string]>, baseline: Map<Element, string>, policy: FinishCommand['policy']): boolean {
  const pattern = policy === 'save' ? /^(?:答案)?(?:保存成功|已保存)[！!。]?$/ : /^(?:试卷|测验|答案)?提交成功[！!。]?$/;
  return messages.some(([element, text]) => baseline.get(element) !== text && pattern.test(text));
}
function sameOriginParent(win: Window): Window | undefined {
  try {
    const parent = win.parent;
    if (!parent || parent === win) return undefined;
    // Reading the document is the only portable same-origin probe.
    return parent.document ? parent : undefined;
  } catch { return undefined; }
}
function shellDocuments(win: Window): Document[] {
  const documents = [win.document];
  let current = win;
  for (let depth = 0; depth < 4; depth += 1) {
    const parent = sameOriginParent(current);
    if (!parent) break;
    documents.push(parent.document);
    current = parent;
  }
  return documents;
}
function submitConfirmations(win: Window, documents: Document[]): HTMLElement[] {
  const local = chapterAction(win, 'confirm');
  const buttons = new Set<HTMLElement>(local ? [local] : []);
  for (const doc of documents) {
    const prompt = doc.querySelector<HTMLElement>('#workpop');
    if (!prompt || !visible(prompt)) continue;
    const button = prompt.querySelector<HTMLElement>('#popok');
    if (!button || !visible(button) || !/确认提交/.test(normalizeText(prompt.querySelector('#popcontent')?.textContent ?? ''))
      || !/^(?:提交|确定|确认)$/.test(normalizeText(button.textContent ?? ''))) continue;
    buttons.add(button);
  }
  return [...buttons];
}

interface FinishWatch {
  token: string;
  policy: FinishCommand['policy'];
  read(startedAt: number): Promise<AnswerPageResult>;
  clear(): void;
}
const finishWatches = new WeakMap<Document, FinishWatch>();

/** The course shell can still see its own feedback if the quiz document unloads. */
async function handleFinishFeedback(win: Window, command: FinishFeedbackCommand): Promise<AnswerPageResult> {
  if (win !== win.top) return { ok: false };
  const doc = win.document;
  const view = doc.defaultView;
  if (!view) return { ok: false };
  const current = finishWatches.get(doc);
  if (command.phase !== 'watch') {
    if (current?.token !== command.token || current.policy !== command.policy) return { ok: false };
    if (command.phase === 'clear') { current.clear(); return { ok: true }; }
    return command.startedAt === undefined ? { ok: false } : current.read(command.startedAt);
  }
  const chapter = readChapterPage(doc);
  if (!chapter?.settled) return { ok: false };
  current?.clear();
  const abort = new AbortController();
  const watchedAt = Date.now();
  let seenAt = -Infinity;
  let baseline = new Map(successMessages(doc, false));
  const sameChapter = () => {
    const live = readChapterPage(doc);
    return live?.settled && live.courseKey === chapter.courseKey && live.currentChapterId === chapter.currentChapterId && live.frameKey === chapter.frameKey;
  };
  const record = () => {
    const messages = successMessages(doc, false);
    if (freshSuccess(messages, baseline, command.policy) && sameChapter()) seenAt = Date.now();
    baseline = new Map(messages);
  };
  const observer = new view.MutationObserver(record);
  observer.observe(doc, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['style', 'class', 'hidden', 'aria-hidden'] });
  const expiry = win.setTimeout(() => watch.clear(), 15000);
  const watch: FinishWatch = {
    token: command.token, policy: command.policy,
    async read(startedAt) {
      if (startedAt < watchedAt || startedAt > Date.now()) return { ok: false };
      const deadline = startedAt + finishTimeout;
      while (!abort.signal.aborted && sameChapter()) {
        record();
        if (seenAt >= startedAt && seenAt <= deadline) return { ok: true, outcome: command.policy === 'save' ? 'saved' : 'submitted' };
        if (Date.now() >= deadline) break;
        await delay(win, abort.signal);
      }
      return { ok: false, error: finishUnconfirmed };
    },
    clear() {
      abort.abort();
      observer.disconnect();
      win.clearTimeout(expiry);
      if (finishWatches.get(doc) === watch) finishWatches.delete(doc);
    },
  };
  finishWatches.set(doc, watch);
  return { ok: true };
}

async function finish(win: Window, command: FinishCommand, signal: AbortSignal, onStart?: (startedAt: number) => void): Promise<AnswerPageResult> {
  const expected = new Map(command.expected.map(item => [item.key, item]));
  function validate(): PageInspection {
    assertActive(signal);
    const inspection = inspectQuestionPage(win);
    const page = inspection.snapshot;
    if (page.documentKey !== command.documentKey || page.scopeKey !== command.scopeKey || page.scene !== 'chapter-test' || page.complete) throw new Error('章节测验已变化或完成，未执行保存或提交。');
    if (page.reason) throw new Error(page.reason);
    if (command.expected.length !== inspection.entries.length || !expected.size || expected.size !== command.expected.length) throw new Error('题目清单不一致，未执行保存或提交。');
    if (page.loadingQuestions) throw new Error('还有题目正在加载，请等待后再保存或提交。');
    for (const entry of inspection.entries) {
      const answer = expected.get(entry.snapshot.key);
      const state = readQuestionControl(win, entry, page.complete);
      if (!answer || entry.snapshot.fingerprint !== answer.fingerprint || state.version !== answer.version) throw new Error('题目或答案已变化，未执行保存或提交。');
      if (command.policy === 'submit' && (!state.ready || !state.complete)) throw new Error('仍有未完成或不支持的题目，未提交。');
    }
    if (command.policy === 'submit' && !page.allLoaded) throw new Error('无法确认整份测验已加载，未提交。');
    return inspection;
  }
  const initial = validate();
  if (!(command.policy === 'save' ? initial.snapshot.canSave : initial.snapshot.canSubmit)) throw new Error('当前页面没有已核对的原生保存／提交入口，请手动处理。');
  const documents = shellDocuments(win);
  const quizDoc = documents[0];
  const shellDoc = documents[documents.length - 1];
  const card = shellDoc.querySelector('iframe#iframe[info="card"],iframe#iframe');
  const canReportStart = card && shellDoc.defaultView === win.top && documents.some(doc => doc.defaultView?.frameElement === card);
  if (command.policy === 'submit' && submitConfirmations(win, documents).length) throw new Error('页面已有提交确认，请先手动处理。');
  const action = chapterAction(win, command.policy)!;
  const messages = () => documents.flatMap(doc => doc.defaultView ? successMessages(doc, doc === quizDoc) : []);
  const baseline = new Map(messages());
  function acknowledge(): AnswerPageResult {
    if (quizDoc.defaultView && !pageComplete(quizDoc)) {
      // An editable paper may still have new manual edits even though the earlier action succeeded.
      const live = inspectQuestionPage(win);
      if (live.entries.length && (live.snapshot.scopeKey !== command.scopeKey || live.entries.length !== expected.size)) {
        throw new Error('操作后题目清单已变化，请在当前页面核对。');
      }
      for (const entry of live.entries) {
        const answer = expected.get(entry.snapshot.key);
        if (!answer || answer.fingerprint !== entry.snapshot.fingerprint) throw new Error('操作后题目已变化，请在当前页面核对。');
        const state = readQuestionControl(win, entry, false);
        if (state.version !== answer.version) throw new Error('操作后答案已变化，请留在页面核对最新内容。');
      }
    }
    return { ok: true, outcome: command.policy === 'save' ? 'saved' : 'submitted' };
  }
  let deadline = Date.now() + finishTimeout;
  let confirmed = false;
  if (command.policy === 'save' && canReportStart) onStart?.(Date.now());
  action.click();
  while (Date.now() < deadline) {
    assertActive(signal);
    if (freshSuccess(messages(), baseline, command.policy)) return acknowledge();
    if (command.policy === 'submit') {
      if (quizDoc.defaultView && pageComplete(quizDoc)) return { ok: true, outcome: 'submitted' };
      if (!confirmed && quizDoc.defaultView) {
        const buttons = submitConfirmations(win, documents);
        if (buttons.length > 1) throw new Error('页面出现多个提交确认入口，请手动核对。');
        if (buttons.length) {
          validate();
          const startedAt = Date.now();
          confirmed = true;
          deadline = startedAt + finishTimeout;
          if (canReportStart) onStart?.(startedAt);
          buttons[0].click();
        }
      }
    }
    await delay(shellDoc.defaultView ?? win, signal);
  }
  return { ok: false, error: finishUnconfirmed, finishUnconfirmed: true };
}

function nextQuestion(win: Window, command: Extract<AnswerPageCommand, { action: 'next-question' }>): AnswerPageResult {
  const inspection = inspectQuestionPage(win);
  const page = inspection.snapshot;
  if (page.documentKey !== command.documentKey || page.scopeKey !== command.scopeKey || page.scene !== 'exam' || page.complete) {
    throw new Error('考试页面已变化，未自动跳转下一题。');
  }
  if (!page.pagination?.hasNext) throw new Error('当前已是最后一题或未找到“下一题”按钮。');
  for (const entry of inspection.entries) {
    for (const field of entry.texts) {
      field.editor?.sync?.();
    }
  }
  const button = singleQuestionNextAction(win);
  if (!button) throw new Error('未找到可用的“下一题”按钮，已停止自动翻页。');
  button.click();
  return { ok: true, outcome: 'navigated' };
}

/** Page dispatcher. Secrets and external answer requests never enter this module. */
export async function handleAnswerPageCommand(win: Window, command: AnswerPageCommand, onFinishStarted?: (startedAt: number) => void): Promise<AnswerPageResult> {
  if (command.action === 'cancel') {
    finishWatches.get(win.document)?.clear();
    operations.get(win.document)?.abort();
    operations.delete(win.document);
    return { ok: true };
  }
  try {
    if (command.action === 'finish-feedback') return await handleFinishFeedback(win, command);
    if (command.action === 'inspect') {
      const chaoxing = getDocumentPlatform(win)?.id === 'chaoxing';
      if (chaoxing) await prepareQuestionFont(win.document);
      const inspection = inspectQuestionPage(win);
      for (const entry of chaoxing ? inspection.entries : []) {
        // Copy formatting is optional and cannot block the structured answer snapshot.
        try { entry.snapshot.markdown = captureQuestionSnapshotMarkdown(entry.snapshot, entry.root); }
        catch { /* Legacy structured snapshots remain fully usable for preview and answering. */ }
      }
      return { ok: true, snapshot: inspection.snapshot };
    }
    if (command.action === 'read') {
      const { entry, inspection } = locate(win, command, true);
      return { ok: true, control: readQuestionControl(win, entry, inspection.snapshot.complete) };
    }
    if (command.action === 'scroll') {
      const { entry } = locate(win, command, true);
      if (typeof entry.root.scrollIntoView === 'function') {
        const reduced = typeof win.matchMedia === 'function' && win.matchMedia('(prefers-reduced-motion: reduce)').matches;
        entry.root.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'center' });
      }
      return { ok: true };
    }
    if (operations.has(win.document)) throw new Error('当前题目页面仍有操作进行中，请先停止。');
    const abort = new AbortController();
    operations.set(win.document, abort);
    try {
      if (command.action === 'write') return await write(win, command, abort.signal);
      if (command.action === 'finish') return await finish(win, command, abort.signal, onFinishStarted);
      if (command.action === 'next-question') return nextQuestion(win, command);
      const { entry, inspection } = locate(win, command);
      const before = readQuestionControl(win, entry, inspection.snapshot.complete);
      const force = command.force === true && inspection.snapshot.scene === 'chapter-test';
      if (!before.ready && !force) throw new Error(before.error || '当前题目不可处理。');
      const timeout = win.setTimeout(() => abort.abort(new DOMException('图片读取超时。', 'TimeoutError')), 15000);
      try {
        const prepared = await prepareQuestionImages(win, entry.root, entry.snapshot, abort.signal, force);
        assertActive(abort.signal);
        const { entry: after, inspection: live } = locate(win, command);
        if (after.root !== entry.root || readQuestionControl(win, after, live.snapshot.complete).version !== before.version) throw new Error('图片读取期间题目或答案已变化，请重试。');
        return { ok: true, prepared };
      } finally { win.clearTimeout(timeout); }
    } finally { if (operations.get(win.document) === abort) operations.delete(win.document); }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : '题目页面操作失败，请重新扫描。' };
  }
}
