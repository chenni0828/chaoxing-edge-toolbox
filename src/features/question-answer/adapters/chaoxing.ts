import type { QuestionKind, QuestionOption, QuestionPageSnapshot, QuestionSnapshot, SingleQuestionPagination } from '../types';
import { readQuestionTextDetails, type QuestionTextRead } from '../../question-font';
import { normalizeProgramCode } from '../normalize';
import { choiceInputs, choiceLetter, choiceState, examChoiceBodies, examChoiceImages, examChoiceParts, excludedQuestionContent } from './chaoxing-choices';
import { disabled, imageAddress, isPageVisible, normalizeText, signature, visible,
  type AnswerEditor, type ChoiceControl, type MatchControl, type PageInspection, type ProgramControl, type QuestionEntry, type TextControl,
} from './shared';

const documents = new WeakMap<Document, string>();

/** Only question-owned content is read; answer/editing areas are deliberately omitted. */
type TextReads = Map<Node, QuestionTextRead & { original: string }>;
function questionText(element: Element, images: string[], omitChoices = false, reads?: TextReads, remainingChoiceImages?: Set<Element>): string {
  function walk(node: Node): string {
    if (node.nodeType === 3) {
      const result = readQuestionTextDetails(node);
      reads?.set(node, { ...result, original: node.textContent ?? '' });
      return result.text;
    }
    if (node.nodeType !== 1) return '';
    const current = node as Element;
    if (current !== element && (current.matches(excludedQuestionContent) || (omitChoices && current.matches('.saveSingleSelect')))) return '';
    if (current.hasAttribute('hidden') || /display\s*:\s*none|visibility\s*:\s*hidden/i.test(current.getAttribute('style') ?? '')) return '';
    if (current.tagName === 'MJX-CONTAINER' || current.tagName === 'MATH') {
      // MathJax SVG output has no readable text nodes; the original TeX is the only faithful source.
      const latex = current.getAttribute('data-latex') ?? current.querySelector('[data-latex]')?.getAttribute('data-latex') ?? current.getAttribute('alttext');
      if (latex?.trim()) {
        // The source formula already represents its rendered fallback images.
        if (remainingChoiceImages?.size) current.querySelectorAll('img').forEach(image => remainingChoiceImages.delete(image));
        return `$${latex.trim()}$`;
      }
    }
    if (current.tagName === 'IMG') {
      if (remainingChoiceImages && !remainingChoiceImages.delete(current)) return '';
      const url = imageAddress(current);
      if (!url) return '[图片地址不可用]';
      if (!images.includes(url)) images.push(url);
      return `[图片${images.indexOf(url) + 1}]`;
    }
    if (current.tagName === 'BR') return '\n';
    const text = Array.from(current.childNodes, walk).join('');
    return /^(P|DIV|LI|TR|PRE|H[1-6])$/.test(current.tagName) ? `${text}\n` : text;
  }
  return normalizeText(walk(element)).replace(/\n{3,}/g, '\n\n');
}

function kindFor(number: number): QuestionKind {
  return number === 0 ? 'single' : number === 1 ? 'multiple' : number === 3 ? 'judgement'
    : [2, 4, 5, 6, 7, 8, 9, 10].includes(number) ? 'completion' : number === 11 ? 'line'
      : number === 14 ? 'fill' : number === 15 ? 'reader' : number === 17 ? 'program' : 'unsupported';
}

function makeChoices(nodes: HTMLElement[], root: Element, images: string[], child = false, reads?: TextReads, remainingImages?: Set<Element>): ChoiceControl[] {
  const used = new Set<Element>();
  return nodes.flatMap((element): ChoiceControl[] => {
    const state = child ? element : choiceState(element, root);
    if (used.has(state)) return [];
    const index = used.size;
    used.add(state);
    const inputs = Array.from(state.querySelectorAll<HTMLInputElement>(choiceInputs));
    const input = inputs.length === 1 ? inputs[0] : undefined;
    const parts = remainingImages?.size ? examChoiceParts(element, root, remainingImages) : [element];
    let bodyText = '';
    let text = parts.map(part => {
      const value = questionText(part, images, false, reads, remainingImages);
      if (part !== element) return value;
      bodyText = value;
      return value.replace(/^\s*[A-Z][.．、:：)）]\s*/, '').trim();
    }).filter(Boolean).join(' ');
    const label = child ? element.getAttribute('data') ?? '' : choiceLetter(state, bodyText, index);
    if (!text && state.querySelector('.ri')) text = '正确';
    if (!text && state.querySelector('.wr')) text = '错误';
    return [{ option: { id: `option-${index + 1}`, label, text }, element, input, state }];
  });
}
function editors(win: Window): AnswerEditor[] {
  const value = (win as Window & { UE?: { instants?: Record<string, AnswerEditor> } }).UE?.instants;
  return value && typeof value === 'object' ? Object.values(value) : [];
}
function textControls(win: Window, root: HTMLElement, chapter: boolean, anywhere = false): TextControl[] {
  const hosts = chapter ? ['ul'] : ['.textDIV', '.eidtDiv'];
  const selector = hosts.flatMap(host => [`${host} textarea`, `${host} input[type=text]`, `${host} input:not([type])`]).join(',');
  const nodes = Array.from(root.querySelectorAll<HTMLElement>(anywhere
    ? 'textarea,input[type=text],input[type=number],input[type=search],input[type=email],input[type=url],input[type=tel],input:not([type]),[contenteditable=true],[contenteditable=""],[contenteditable=plaintext-only]' : selector))
    .filter(element => !/^(?:questionIds?|workAnswerId|workId|paperId|jobid|type\d*|answertype.*)$/i.test(element.getAttribute('name') || element.id)
      && (!anywhere || !element.closest('.Zy_TItle,.analysis,[data-cx-toolbox]')));
  return nodes.map((element, index) => {
    const id = `field-${index + 1}`;
    if (element.hasAttribute('contenteditable') && !element.matches('textarea,input')) return { id, element, editable: true, waiting: false };
    const host = element.closest('.textDIV,.eidtDiv') ?? element.parentElement!;
    const candidates = editors(win).filter(editor => editor?.iframe && root.contains(editor.iframe)
      && (host.contains(editor.iframe) || Boolean(editor.container?.contains(element))));
    const editor = candidates.length === 1 ? candidates[0] : undefined;
    const waiting = candidates.length > 1 || Boolean(host.querySelector('iframe')) && !editor
      || Boolean(editor && (!editor.isReady || !editor.body || editor.iframe?.contentDocument?.body !== editor.body
        || typeof editor.getContent !== 'function' || typeof editor.setContent !== 'function' || typeof editor.fireEvent !== 'function'));
    return { id, element: element as HTMLTextAreaElement | HTMLInputElement, editor, waiting };
  });
}
function matchControls(root: HTMLElement, chapter: boolean, images: string[], reads: TextReads, anywhere = false): MatchControl[] {
  if (chapter) {
    return Array.from(root.querySelectorAll<HTMLSelectElement>(anywhere ? 'select:not([multiple])' : '.thirdUlList select.dept_select')).map((element, index) => ({
      id: `field-${index + 1}`, element,
      options: Array.from(element.options).filter(option => option.value && !option.disabled).map((option, i) => ({
        option: { id: `match-${i + 1}`, label: option.value, text: questionText(option, images, false, reads) }, value: option.value, element: option,
      })),
    }));
  }
  const boxes = Array.from(root.querySelectorAll<HTMLElement>('.line_answer_ct .selectBox'));
  const inputs = Array.from(root.querySelectorAll<HTMLInputElement>('.line_answer input[name^=answer]'));
  if (boxes.length !== inputs.length) return [];
  return boxes.map((box, index) => ({ id: `field-${index + 1}`, element: inputs[index],
    options: Array.from(box.querySelectorAll<HTMLElement>('li[data] a')).map((element, i) => ({
      option: { id: `match-${i + 1}`, label: element.parentElement!.getAttribute('data') ?? '', text: questionText(element, images, false, reads) },
      value: element.parentElement!.getAttribute('data') ?? '', element,
    })),
  }));
}

type ProgramEditor = { getValue(): string; setValue(value: string): void; getOption?(name: string): unknown };
type ProgramWindow = Window & { codeEditors?: Record<string, ProgramEditor> };
function programRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
function programEditor(win: Window, root: HTMLElement, qid: string): ProgramEditor | undefined {
  const wrapper = root.querySelector<HTMLElement & { CodeMirror?: ProgramEditor }>('.codeEditWrap .CodeMirror, .codeEditorBoxDiv .CodeMirror')
    ?? root.querySelector<HTMLElement & { CodeMirror?: ProgramEditor }>('.CodeMirror');
  const candidate = wrapper?.CodeMirror ?? (win as ProgramWindow).codeEditors?.[qid];
  return candidate && typeof candidate.getValue === 'function' && typeof candidate.setValue === 'function' ? candidate : undefined;
}
function programLanguage(root: HTMLElement): { language: string; languageId: string } {
  const label = normalizeText(root.querySelector('.langList p span')?.textContent ?? '');
  const codeName = normalizeText(root.querySelector<HTMLElement>('.langList')?.getAttribute('codename') ?? '');
  const chosen = (value: string) => value && !/^请选择程序语言$/.test(value) ? value : '';
  const languageId = normalizeText(root.querySelector<HTMLInputElement>('input.languageSelect')?.value ?? '') || '-1';
  return { language: chosen(label) || chosen(codeName) || '未指定', languageId };
}
function programTemplate(root: HTMLElement, language: string, languageId: string): string {
  const raw = root.querySelector<HTMLElement>('.codeEditorBoxDiv[prepared-code]')?.getAttribute('prepared-code');
  if (!raw) return '';
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return '';
    const entries = parsed.map(programRecord).filter((item): item is Record<string, unknown> => Boolean(item));
    const match = entries.find(item => String(item.codeNum ?? '') === languageId)
      ?? entries.find(item => normalizeText(String(item.codeName ?? '')) === language) ?? entries[0];
    return typeof match?.code === 'string' ? normalizeProgramCode(match.code) ?? '' : '';
  } catch { return ''; }
}
/** The page stores [{language, answer(html), answerTxt(plain code)}]; read the plain mirror, never the html. */
export function readSavedProgramCode(root: HTMLElement, qid: string, languageId: string): string {
  const input = Array.from(root.querySelectorAll<HTMLInputElement>('input[name^="answer"]')).find(element => element.name === `answer${qid}`);
  const raw = input?.value.trim() ?? '';
  if (!raw) return '';
  try {
    const parsed: unknown = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      const entries = parsed.map(programRecord).filter((item): item is Record<string, unknown> => Boolean(item));
      const match = entries.find(item => String(item.language ?? '') === languageId) ?? entries[0];
      if (typeof match?.answerTxt === 'string') return normalizeProgramCode(match.answerTxt) ?? '';
    }
  } catch { /* Older templates may store plain code. */ }
  return normalizeProgramCode(raw) ?? '';
}
function programControl(win: Window, root: HTMLElement, qid: string): ProgramControl {
  const { language, languageId } = programLanguage(root);
  const editor = programEditor(win, root, qid);
  return {
    editor, language, languageId,
    template: programTemplate(root, language, languageId),
    saved: readSavedProgramCode(root, qid, languageId),
    waiting: !editor,
    readOnly: Boolean(editor?.getOption?.('readOnly')),
  };
}

function chapterQuestionIdentity(root: HTMLElement, typeNodes: HTMLInputElement[]): Pick<QuestionEntry, 'sourceId' | 'blockedReason'> {
  const candidates: Array<string | null | undefined> = [root.getAttribute('data-question-id')];
  const belongsToQuestion = (input: HTMLInputElement) => input.closest('.TiMu,.reading_answer,.filling_answer') === root;
  for (const input of root.querySelectorAll<HTMLInputElement>('input[name=questionId]')) {
    if (belongsToQuestion(input)) candidates.push(input.value);
  }
  for (const input of typeNodes) {
    if (belongsToQuestion(input)) candidates.push(/^answertype(\d+)$/i.exec(input.id)?.[1], /^type(\d+)$/i.exec(input.name)?.[1]);
  }
  // .TiMu[data] is a question type. The outer wrapper's data must agree with its ID.
  const wrapper = root.closest('.singleQuesId');
  if (wrapper && wrapper.querySelectorAll('.TiMu').length === 1) {
    const wrapperId = /^question(\d+)$/.exec(wrapper.id)?.[1];
    const declaredId = wrapper.getAttribute('data')?.trim();
    if (wrapperId && declaredId) candidates.push(wrapperId, declaredId);
  }
  const ids = [...new Set(candidates.map(id => id?.trim()).filter((id): id is string => Boolean(id)))];
  if (ids.length === 1) return { sourceId: ids[0] };
  return { sourceId: '', blockedReason: ids.length ? '题目标识相互冲突。' : '题目缺少稳定标识。' };
}

function entryFor(win: Window, root: HTMLElement, index: number, chapter: boolean): QuestionEntry {
  const images: string[] = [];
  const reads: TextReads = new Map();
  const typeNodes = Array.from(root.querySelectorAll<HTMLInputElement>('input[id^=answertype],input[name^=type]'))
    .filter(node => /^answertype\d*$/i.test(node.id) || /^type\d+$/i.test(node.name));
  const codes = [...new Set(typeNodes.map(node => node.value).filter(value => /^\d+$/.test(value)))];
  let kind = codes.length === 1 ? kindFor(Number(codes[0])) : 'unsupported';
  const unknownType = chapter && (kind === 'unsupported' || kind === 'fill' || kind === 'reader');
  const inputs = chapter ? Array.from(root.querySelectorAll<HTMLInputElement>(choiceInputs)) : [];
  const plainFields = chapter && (unknownType || kind === 'completion') ? textControls(win, root, true, true) : [];
  const selects = chapter ? root.querySelectorAll('select') : [];
  const specialized = root.querySelector('.CodeMirror,.ace_editor,.monaco-editor,.codeEditWrap,.proceduralQue');
  if (chapter && kind === 'unsupported' && !specialized) {
    if (inputs.length >= 2 && !plainFields.length && !selects.length && (inputs[0].type === 'checkbox' || inputs[0].name)
      && inputs.every(input => input.type === inputs[0].type && input.name === inputs[0].name)) {
      kind = inputs[0].type === 'checkbox' ? 'multiple' : 'single';
    } else if (plainFields.length && !inputs.length && !selects.length) kind = 'completion';
    else if (selects.length && !inputs.length && !plainFields.length) kind = 'line';
  }
  const title = chapter ? root.querySelector('.Zy_TItle .clearfix') ?? root.querySelector('.Zy_TItle')
    : root.querySelector('.splitS-left .mark_name,.mark_name');
  const number = /^\s*(\d+)[.．、)）]?/.exec(title?.textContent ?? '')?.[1] ?? String(index + 1);
  let stem = title ? questionText(title, images, false, reads).replace(/^\s*\d+[.．、)）]\s*/, '').replace(/^\s*[(（【][^\n)）】]*(?:题|名词解释|完形填空|阅读理解)[^\n)）】]*[)）】]\s*/, '').trim() : '';
  if (!stem && chapter) stem = questionText(root, images, true, reads);
  if (kind === 'line') {
    const columns = root.querySelectorAll('.firstUlList,.secondUlList,.line_wid_half.fl,.line_wid_half.fr');
    stem += Array.from(columns, node => `\n${questionText(node, images, false, reads)}`).join('');
  }
  const chapterIdentity = chapter ? chapterQuestionIdentity(root, typeNodes) : undefined;
  const blockedReason = chapterIdentity?.blockedReason;
  const sourceId = chapterIdentity?.sourceId ?? (root.getAttribute('data-question-id') || root.getAttribute('data')
    || root.querySelector<HTMLInputElement>('input[name=questionId]')?.value
    || typeNodes[0]?.id.replace(/^answertype/, '') || typeNodes[0]?.name.replace(/^type/, '') || root.id);
  const program = kind === 'program' && !blockedReason ? programControl(win, root, sourceId) : undefined;
  const choiceNodes = chapter ? Array.from(root.querySelectorAll<HTMLElement>('ul li .after,ul li label:not(.before)'))
    : examChoiceBodies(root);
  const isChoice = ['single', 'multiple', 'judgement'].includes(kind);
  const remainingImages = isChoice && !chapter ? examChoiceImages(root, choiceNodes) : undefined;
  let choices = isChoice || unknownType ? makeChoices(choiceNodes, root, images, false, reads, remainingImages) : [];
  if (chapter && inputs.length && inputs.some(input => !choices.some(choice => choice.input === input))) {
    choices = inputs.map((input, i) => {
      const node = input.labels?.[0] ?? input.closest('li') ?? input;
      const label = String.fromCharCode(65 + i);
      return { input, element: input, state: node, option: { id: `option-${i + 1}`, label,
        text: questionText(node, images, false, reads) || input.getAttribute('aria-label') || '' } };
    });
  }
  const texts = kind === 'completion' ? (chapter ? plainFields : textControls(win, root, false)) : [];
  const matches = kind === 'line' ? matchControls(root, chapter, images, reads, unknownType) : [];
  const children = ['reader', 'fill'].includes(kind) ? Array.from(root.querySelectorAll<HTMLElement>(kind === 'reader' ? '.reading_answer' : '.filling_answer')).map((child, i) => ({
    id: `child-${i + 1}`, stem: questionText(child, images, true, reads), choices: makeChoices(Array.from(child.querySelectorAll<HTMLElement>('span.saveSingleSelect[data]')), child, images, true, reads),
  })) : [];
  let reason = !sourceId ? '题目缺少稳定标识。' : !stem ? '未识别到完整题干。' : unknownType || kind === 'unsupported' ? '暂不支持此题型。' : '';
  const textReads = [...reads.values()];
  const unresolved = textReads.flatMap(read => read.unresolved);
  const unresolvedCount = unresolved.reduce((sum, item) => sum + item.count, 0);
  const pending = textReads.some(read => read.pending);
  // Font preparation can wait, but must never replace a structural rejection.
  if (!reason && pending) reason = '正在准备本页加密文字，请稍候重新读取。';
  const recognitionOversized = unresolved.length > 1024 || unresolved.some(item => item.raw.length > 32000)
    || unresolved.reduce((sum, item) => sum + item.raw.length, 0) > 128000;
  if (kind === 'program' && program) {
    if (program.languageId === '-1' || program.language === '未指定') reason = '请先在页面上选择程序语言。';
    else if (program.waiting) reason = root.querySelector('.ace_editor,.monaco-editor') ? '当前程序题编辑器模板暂不支持。' : '编程编辑器尚未就绪，请稍候重新读取。';
  } else if (root.querySelector('.CodeMirror,.ace_editor,.monaco-editor,.codeEditWrap,.proceduralQue')) reason = '专用编程编辑器暂不支持。';
  if (isChoice && (choices.length < 2 || choices.some(item => !item.option.text))) reason = '选项结构不完整。';
  if (remainingImages?.size) reason = '有配图无法确定属于哪个选项，请核对原题。';
  if (kind === 'completion' && (!texts.length || texts.some(item => item.waiting))) reason = '文本答题控件未就绪或结构暂不支持。';
  if (kind === 'line' && (!matches.length || matches.some(item => !item.options.length || item.options.some(option => !option.value)))) reason = '连线控件结构不完整。';
  if (['fill', 'reader'].includes(kind) && (!children.length || children.some(child => child.choices.length < 2))) reason = '阅读／完形子题结构不完整。';
  if (images.length > 16 || JSON.stringify([stem, choices.map(choice => choice.option), matches.map(field => field.options.map(option => option.option)), children.map(child => [child.stem, child.choices.map(choice => choice.option)])]).includes('[图片地址不可用]')) reason = '题目图片过多或包含不可用地址。';
  if (blockedReason) reason = blockedReason;
  const snapshot: QuestionSnapshot = { key: blockedReason ? `unidentified-question:${index}` : `question:${signature(sourceId || `missing-${index}`)}`, fingerprint: '', number, kind, stem,
    options: choices.map(item => item.option), fields: kind === 'line' ? matches.map(item => ({ id: item.id, options: item.options.map(option => option.option) })) : texts.map(item => ({ id: item.id })),
    children: children.map(child => ({ id: child.id, stem: child.stem, options: child.choices.map(item => item.option) })), images,
    ...(program ? { program: { language: program.language } } : {}),
    supported: !reason, ...(reason ? { reason } : {}),
    ...(unresolvedCount && !recognitionOversized ? { textRecognition: {
      status: pending ? 'pending' as const : textReads.some(read => read.recognizedCount) ? 'partial' as const : 'unavailable' as const,
      unresolvedCount, unresolved,
    } } : {}),
  };
  if (chapter && reason && sourceId && !pending && !specialized) {
    const mapped = isChoice ? choices.length >= 2 && (!unknownType || inputs.length === choices.length)
      : kind === 'completion' ? texts.length > 0 && texts.every(field => !field.waiting)
      : kind === 'line' ? matches.length > 0 && matches.length === selects.length && matches.every(field => field.options.length > 0)
      : (kind === 'reader' || kind === 'fill') && children.length > 0 && children.every(child => child.choices.length >= 2);
    // Every answer control must be accounted for before an inferred answer can count toward submission.
    const controls = root.querySelectorAll('textarea,select,input:not([type=hidden],[type=button],[type=submit],[type=reset]),iframe,[contenteditable]:not([contenteditable=false]),[role=radio],[role=checkbox],[role=textbox],canvas');
    const unmapped = Array.from(controls).some(node =>
      !texts.some(field => field.element === node || field.editor?.iframe === node || field.editor?.body === node)
      && !choices.some(choice => choice.input === node || choice.element === node || choice.state === node)
      && !matches.some(field => field.element === node)
      && !children.some(child => child.choices.some(choice => choice.element === node || choice.input === node || choice.state === node)));
    if (mapped && !unmapped) snapshot.forceWritable = true;
  }
  // Include original question-only text so different undecoded codes cannot share a placeholder identity.
  snapshot.fingerprint = signature(JSON.stringify([snapshot.kind, snapshot.stem, snapshot.options, snapshot.fields, snapshot.children, snapshot.images, snapshot.program, snapshot.reason,
    signature(JSON.stringify(textReads.map(read => read.original)))]));
  // An unsupported oversized question still needs a transportable explanation.
  // No partially truncated image set may become an answer request.
  const imagePayloadInvalid = images.length > 16 || images.some(image => image.length > (image.startsWith('data:') ? 4_000_000 : 4096))
    || images.filter(image => image.startsWith('data:')).reduce((size, image) => size + image.length, 0) > 12_000_000;
  const textPayloadInvalid = recognitionOversized || snapshot.stem.length > 32000 || snapshot.options.some(option => option.text.length > 16000)
    || snapshot.fields.some(field => field.options?.some(option => option.text.length > 16000))
    || snapshot.children.some(child => child.stem.length > 16000 || child.options.some(option => option.text.length > 16000));
  if (imagePayloadInvalid || textPayloadInvalid) {
    snapshot.supported = false;
    delete snapshot.forceWritable;
    snapshot.reason = blockedReason || '题目内容或图片超过处理上限，请手动处理。';
    if (imagePayloadInvalid) snapshot.images = [];
    snapshot.stem = snapshot.stem.slice(0, 32000);
    const shorten = (option: QuestionOption) => { option.text = option.text.slice(0, 16000); };
    snapshot.options.forEach(shorten);
    snapshot.fields.forEach(field => field.options?.forEach(shorten));
    snapshot.children.forEach(child => { child.stem = child.stem.slice(0, 16000); child.options.forEach(shorten); });
  }
  // Several unrelated text question types use 'completion'. Only type 2 is a blank.
  const isBlank = !chapter && kind === 'completion' && codes[0] === '2';
  return { root, snapshot, sourceId, choices, texts, matches, children, isBlank,
    ...(program ? { program } : {}), ...(blockedReason ? { blockedReason } : {}) };
}

export function pageComplete(doc: Document): boolean {
  return Boolean(Array.from(doc.querySelectorAll('.testTit_status_complete')).some(visible));
}
export function chapterAction(win: Window, action: 'save' | 'submit' | 'confirm'): HTMLElement | undefined {
  const method = action === 'save' ? 'noSubmit' : action === 'submit' ? 'btnBlueSubmit' : 'submitCheckTimes';
  if (typeof (win as unknown as Record<string, unknown>)[method] !== 'function') return undefined;
  const targets = Array.from(win.document.querySelectorAll<HTMLElement>('[onclick]')).filter(element => {
    const code = (element.getAttribute('onclick') ?? '').trim();
    return new RegExp(`^(?:return\\s+)?(?:window\\.)?${method}\\(\\s*\\)\\s*;?$`).test(code) && visible(element) && !disabled(element);
  });
  return targets.length === 1 ? targets[0] : undefined;
}
export function singleQuestionNextAction(win: Window): HTMLElement | undefined {
  if (typeof (win as unknown as Record<string, unknown>).getTheNextQuestion !== 'function') return undefined;
  const matcher = (element: HTMLElement) => {
    const code = (element.getAttribute('onclick') ?? '').trim();
    return /^(?:return\s+)?(?:window\.)?getTheNextQuestion\(\s*1\s*\)\s*;?$/.test(code) && visible(element) && !disabled(element);
  };
  const scoped = Array.from(win.document.querySelectorAll<HTMLElement>('.nextDiv [onclick]')).filter(matcher);
  if (scoped.length === 1) return scoped[0];
  if (scoped.length > 1) return undefined;
  const fallback = Array.from(win.document.querySelectorAll<HTMLElement>('[onclick]')).filter(matcher);
  return fallback.length === 1 ? fallback[0] : undefined;
}
export function examFullPreviewAction(win: Window): HTMLElement | undefined {
  const doc = win.document;
  const disallowed = Array.from(doc.querySelectorAll('.mark_info')).some(node =>
    visible(node) && /(?:不允许|禁止)\s*整卷预览/.test(normalizeText(node.textContent ?? '')));
  if (disallowed || typeof (win as unknown as Record<string, unknown>).topreview !== 'function') return undefined;
  const targets = Array.from(doc.querySelectorAll<HTMLElement>('[onclick]')).filter(element => {
    const code = (element.getAttribute('onclick') ?? '').trim();
    return /^(?:return\s+)?(?:window\.)?topreview\(\s*\)\s*;?$/.test(code) && visible(element) && !disabled(element);
  });
  return targets.length === 1 ? targets[0] : undefined;
}

/** The observed form1 chapter template declares both paper and per-type counts. */
function chapterFormCensus(doc: Document, entries: QuestionEntry[]): boolean {
  const forms = doc.querySelectorAll('form#form1');
  if (forms.length !== 1 || !entries.length) return false;
  const form = forms[0];
  const container = form.closest('.newTestCon');
  if (!container || !container.querySelector('.newTestTitle .testTit_status')) return false;
  const totals = Array.from(container.querySelectorAll('.ceyan_name p span'))
    .map(node => /^题量\s*[:：]\s*(\d+)$/.exec(normalizeText(node.textContent ?? '')))
    .filter((value): value is RegExpExecArray => Boolean(value));
  if (totals.length !== 1 || Number(totals[0][1]) !== entries.length) return false;
  const wrappers = Array.from(form.querySelectorAll<HTMLElement>('.singleQuesId'));
  if (wrappers.length !== entries.length || wrappers.some(wrapper => !visible(wrapper))) return false;
  if (new Set(entries.map(entry => entry.sourceId)).size !== entries.length) return false;
  if (entries.some((entry, index) => entry.root.closest('.singleQuesId') !== wrappers[index]
    || wrappers[index].querySelectorAll('.TiMu').length !== 1
    || wrappers[index].getAttribute('data') !== entry.sourceId
    || wrappers[index].id !== `question${entry.sourceId}`)) return false;
  const sections = Array.from(form.querySelectorAll('h3.newTestType'));
  if (!sections.length) return false;
  let counted = 0;
  for (const [index, heading] of sections.entries()) {
    const match = /[（(]共\s*(\d+)\s*题[）)]/.exec(normalizeText(heading.textContent ?? ''));
    if (!match) return false;
    const group = wrappers.filter(wrapper => Boolean(heading.compareDocumentPosition(wrapper) & 4)
      && (!sections[index + 1] || Boolean(wrapper.compareDocumentPosition(sections[index + 1]) & 4)));
    if (group.length !== Number(match[1])) return false;
    counted += group.length;
  }
  return counted === entries.length;
}

/** Standalone homework/exam pages must declare the same paper size three independent ways. */
function homeworkExamCensus(doc: Document, entries: QuestionEntry[], paginated: boolean): boolean {
  if (paginated) return false;
  const containers = doc.querySelectorAll('#fanyaMarking');
  if (containers.length !== 1 || !entries.length) return false;
  const container = containers[0];
  if (!visible(container)) return false;
  const totalNodes = Array.from(container.querySelectorAll('.mark_info'));
  if (totalNodes.some(node => !visible(node))) return false;
  const totals = totalNodes
    .flatMap(node => Array.from(normalizeText(node.textContent ?? '').matchAll(/题量\s*[:：]\s*(\d+)/g)))
    .map(match => Number(match[1]));
  if (totals.length !== 1 || totals[0] !== entries.length) return false;

  const questionNodes = Array.from(container.querySelectorAll<HTMLElement>('.questionLi'));
  if (questionNodes.length !== entries.length || questionNodes.some(node => !visible(node))) return false;
  if (new Set(entries.map(entry => entry.sourceId)).size !== entries.length) return false;
  if (entries.some((entry, index) => entry.root !== questionNodes[index]
      || entry.root.parentElement?.closest('.questionLi')
      || entry.root.closest('#fanyaMarking') !== container)) return false;

  const headings = Array.from(container.querySelectorAll<HTMLElement>('.type_tit'));
  if (!headings.length || headings.some(heading => !visible(heading))) return false;
  let counted = 0;
  for (const [index, heading] of headings.entries()) {
    const match = /共\s*(\d+)\s*题/.exec(normalizeText(heading.textContent ?? ''));
    if (!match) return false;
    const group = questionNodes.filter(node => Boolean(heading.compareDocumentPosition(node) & 4)
      && (!headings[index + 1] || Boolean(node.compareDocumentPosition(headings[index + 1]) & 4)));
    if (group.length !== Number(match[1])) return false;
    counted += group.length;
  }
  return counted === totals[0];
}

/** This is an observed frame, never a traversal into arbitrary parent/editor documents. */
export function inspectQuestionPage(win: Window): PageInspection {
  const doc = win.document;
  let documentKey = documents.get(doc);
  if (!documentKey) { documentKey = `answer-document:${win.crypto.randomUUID()}`; documents.set(doc, documentKey); }
  const url = new URL(doc.location.href);
  const allowed = /(^|\.)chaoxing\.com$/.test(url.hostname) && ['http:', 'https:'].includes(url.protocol);
  const chapter = Boolean(doc.querySelector('.TiMu')) && (Boolean(doc.querySelector('.testTit_status')) || ['jobid', '_jobid', 'knowledgeid', 'knowledgeId'].some(key => url.searchParams.has(key)));
  const scene: QuestionPageSnapshot['scene'] = !allowed || !isPageVisible(win) ? 'unsupported'
    : chapter ? 'chapter-test' : /\/(?:mooc2\/)?exam(?:\/|$)/i.test(url.pathname) ? 'exam'
      : /\/(?:mooc2\/)?work(?:\/|$)/i.test(url.pathname) ? 'homework' : 'unsupported';
  const identityValues = Array.from(doc.querySelectorAll<HTMLInputElement>(
    'input[name=workAnswerId],input[name=workId],input[name=examId],input[name=paperId],input[name=testPaperId],input[name=testUserRelationId],input[name=jobid],input[name=questionId],input[name=start],#workId,#workAnswerId,#paperId,#testPaperId,#testUserRelationId,#start',
  )).map(node => [node.name || node.id, node.value]);
  const scopeKey = signature(JSON.stringify([url.href, identityValues, doc.querySelector<HTMLFormElement>('form#submitForm,form#form1,form#submitTest')?.getAttribute('action') ?? '']));
  const roots = scene === 'unsupported' ? [] : Array.from(doc.querySelectorAll<HTMLElement>(chapter ? '.TiMu' : '.questionLi'))
    .filter(root => visible(root) && !root.closest('[data-cx-toolbox],#cx-toolbox-root') && !root.parentElement?.closest(chapter ? '.TiMu' : '.questionLi'));
  const entries = roots.map((root, index) => entryFor(win, root, index, chapter));
  const keys = entries.map(entry => entry.snapshot.key);
  for (const [index, entry] of entries.entries()) {
    if (keys.indexOf(entry.snapshot.key) !== keys.lastIndexOf(entry.snapshot.key)) {
      const reason = '题目标识重复，无法安全定位。';
      entry.snapshot.supported = false;
      delete entry.snapshot.forceWritable;
      entry.snapshot.reason = reason;
      if (chapter) {
        entry.blockedReason = reason;
        entry.snapshot.key = `unidentified-question:${index}`;
      }
    }
  }
  const blockedQuestion = chapter ? entries.find(entry => entry.blockedReason) : undefined;
  const identityReason = blockedQuestion && `${blockedQuestion.blockedReason} 请核对第 ${blockedQuestion.snapshot.number} 题后继续。`;
  // A visible DOM count alone is not a paper census. Only known full-paper declarations qualify.
  const censusValues = Array.from(doc.querySelectorAll<HTMLInputElement>('input#questionIds,input[name=questionIds]')).map(node => node.value.trim());
  const declared = censusValues.length === 1 ? censusValues[0].split(/[,，\s]+/).filter(Boolean) : [];
  const idCensus = entries.length > 0 && declared.length === entries.length && new Set(declared).size === declared.length
    && entries.every(entry => declared.includes(entry.sourceId));
  const paginated = Boolean(doc.querySelector([
    '[onclick*="getTheNextQuestion"]', '[onclick*="nextQuestion"]',
    '.pagination', '.pager', '.layui-laypage', '[class~="pagination"]', '[class~="pager"]',
    '[rel=next]', '[rel=prev]', 'input[name=pageNum]', 'input[name=currentPage]',
  ].join(',')));
  const allLoaded = !identityReason && !paginated && (idCensus
    || (chapter && !censusValues.length && chapterFormCensus(doc, entries))
    || (['homework', 'exam'].includes(scene) && homeworkExamCensus(doc, entries, paginated)));
  const complete = pageComplete(doc);
  const loadingQuestions = chapter && !paginated && !allLoaded && (declared.length > entries.length
    || Array.from(doc.querySelectorAll('.newTestCon .ceyan_name p span')).some(node => {
      const total = /^题量\s*[:：]\s*(\d+)$/.exec(normalizeText(node.textContent ?? ''));
      return total && Number(total[1]) > entries.length;
    }));
  let pagination: SingleQuestionPagination | undefined;
  if (scene === 'exam' && paginated) {
    const examIdentity = Array.from(doc.querySelectorAll<HTMLInputElement>(
      'input[name=testUserRelationId],input[name=paperId],input[name=testPaperId],input[name=courseId],input[name=classId],#testUserRelationId,#paperId,#testPaperId,#courseId,#classId',
    )).map(node => [node.name || node.id, node.value.trim()]).filter(([, value]) => Boolean(value));
    const examKeySource = examIdentity.length ? examIdentity : [[`${url.origin}${url.pathname}`, url.searchParams.get('testPaperId') || url.searchParams.get('examRelationId') || '']];
    const index = doc.querySelector<HTMLInputElement>('input#start,input[name=start]')?.value.trim()
      || url.searchParams.get('start')?.trim()
      || entries[0]?.sourceId
      || '';
    pagination = {
      examKey: `exam:${signature(JSON.stringify(examKeySource))}`,
      index,
      hasNext: Boolean(singleQuestionNextAction(win)),
      ...(examFullPreviewAction(win) ? { canFullPreview: true } : {}),
    };
  }
  const actionReady = scene === 'chapter-test' && Boolean(doc.querySelector('.testTit_status')) && !complete && !identityReason && entries.length > 0;
  return { entries, snapshot: { documentKey, scopeKey, scene, questions: entries.map(entry => entry.snapshot), complete, allLoaded,
    ...(loadingQuestions ? { loadingQuestions: true } : {}),
    ...(pagination ? { pagination } : {}),
    canSave: actionReady && Boolean(chapterAction(win, 'save')), canSubmit: actionReady && allLoaded && Boolean(chapterAction(win, 'submit')),
    ...(scene === 'unsupported' ? { reason: '当前框架不是受支持的章节测验、作业或考试题目页面。' }
      : !entries.length ? { reason: '题目尚未加载。' } : identityReason ? { reason: identityReason } : {}),
  } };
}
