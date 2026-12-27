import { disabled, imageAddress, normalizeText, signature, visible } from '../question-answer/adapters/shared';
import { prepareQuestionImages } from '../question-answer/images';
import { normalizeAnswer } from '../question-answer/normalize';
import type { ApplicableAnswer, PreparedQuestion, QuestionKind, QuestionOption, QuestionSnapshot } from '../question-answer/types';

export type VideoQuizResolver = (prepared: PreparedQuestion, signal: AbortSignal) => Promise<ApplicableAnswer | undefined>;

interface VideoQuizOptions {
  signal: AbortSignal;
  isCurrent?: () => boolean;
  canAutoContinue?: () => boolean;
  mode: 'random' | 'answer';
  resolve?: VideoQuizResolver;
  onState(blocked: boolean, message: string): void;
}

interface Choice {
  element: HTMLElement;
  control: HTMLElement;
  input?: HTMLInputElement;
  option: QuestionOption;
  key: string;
}

const choiceSelector = '.ans-videoquiz-opt label,.ans-videoquiz-opt [role="radio"],.ans-videoquiz-opt [role="checkbox"]';
const nativeRewindSelector = '#spanNotBack,#spanNotBackPoint';
const nativeWrongSelector = `#spanNot,${nativeRewindSelector}`;
const nativeFeedbackSelector = `#spanHas,${nativeWrongSelector}`;
const quizFeedbackSelector = '.ans-videoquiz-result,.ans-videoquiz-feedback,[data-quiz-result]';
const feedbackSelector = `${quizFeedbackSelector},[role="status"],[role="alert"]`;
const retrySelector = 'button,a,[role="button"],input[type="button"]';
const quizMarker = `.ans-videoquiz,.ans-videoquiz-opt,#videoquiz-submit,#videoquiz-continue,${quizFeedbackSelector}`;

function playerBoundary(doc: Document): HTMLElement | null {
  const player = doc.querySelector<HTMLElement>('#video');
  // In the dedicated player document the platform can mount controls beside the video.
  return player && /\/ananas\/modules\/video\//.test(doc.location.pathname) && doc.querySelectorAll('#video').length === 1 ? doc.body : player;
}

function regionOf(boundary: HTMLElement): HTMLElement | undefined {
  const overlays = Array.from(boundary.querySelectorAll<HTMLElement>('.ans-videoquiz')).filter(el => visible(el)
    && Array.from(el.querySelectorAll(`#videoquiz-submit,#videoquiz-continue,${choiceSelector},${feedbackSelector},${nativeFeedbackSelector}`)).some(visible));
  const buttons = Array.from(boundary.querySelectorAll<HTMLElement>('#videoquiz-submit')).filter(visible);
  if (overlays.length > 1 || buttons.length > 1) return;
  const overlay = overlays[0];
  if (overlay && (!buttons.length || overlay.contains(buttons[0]))) return overlay;
  // OCS locates the option labels and submit button independently. Some players mount them as siblings.
  const groups = Array.from(boundary.querySelectorAll<HTMLElement>('.ans-videoquiz-opt')).filter(el => visible(el) && el.querySelector('label,[role="radio"],[role="checkbox"]'));
  if (groups.length !== 1 || buttons.length !== 1 || (overlay && !overlay.contains(groups[0]))) return;
  let region: HTMLElement | null = overlay ?? groups[0].parentElement;
  while (region && boundary.contains(region) && !region.contains(buttons[0])) region = region.parentElement;
  if (region && boundary.contains(region)) return region;
}

type Verdict = 'correct' | 'wrong';

function feedbackOf(boundary: HTMLElement, root: HTMLElement | undefined): Set<Verdict> {
  const feedback = new Set<Verdict>();
  const nodes = new Set(boundary.querySelectorAll<HTMLElement>(quizFeedbackSelector));
  // Generic status nodes count only inside the quiz, never in the surrounding player/document.
  for (const node of root?.querySelectorAll<HTMLElement>('[role="status"],[role="alert"]') ?? []) {
    if (root !== boundary || node.closest('.ans-videoquiz')) nodes.add(node);
  }
  for (const node of nodes) {
    if (!visible(node)) continue;
    const status = node.dataset.quizResult?.trim().toLowerCase() ?? '';
    const text = normalizeText(node.textContent ?? '').replace(/\s+/gu, '');
    const wrong = /^(?:wrong|incorrect|failed)$/.test(status)
      || /(?:回答|作答|答题)(?:不正确|错误)|答错了|^错误[！!。]?$/u.test(text);
    const correct = /^(?:correct|passed)$/.test(status)
      || /(?:回答|作答|答题)正确|答对了|^正确[！!。]?$/u.test(text);
    if (wrong || correct) feedback.add(wrong ? 'wrong' : 'correct');
  }
  for (const node of boundary.querySelectorAll(`:is(.ans-videoquiz) :is(${nativeFeedbackSelector})`)) {
    if (visible(node)) feedback.add(node.id === 'spanHas' ? 'correct' : 'wrong');
  }
  return feedback;
}

function hasRewindFeedback(boundary: HTMLElement): boolean {
  return Array.from(boundary.querySelectorAll(nativeRewindSelector)).some(visible);
}

function isRetry(control: HTMLElement): boolean {
  const label = normalizeText(control.getAttribute('aria-label') ?? (control as HTMLInputElement).value ?? control.textContent ?? '');
  return control.dataset.quizAction === 'retry' || /^(?:重试|重新作答|重新答题|再试一次|再答一次)$/u.test(label || normalizeText(control.textContent ?? ''));
}

function content(element: Element, images: string[]): string {
  function walk(node: Node): string {
    if (node.nodeType === 3) return node.textContent ?? '';
    if (node.nodeType !== 1) return '';
    const el = node as Element;
    if (el.matches('script,style,input,button,[hidden],[aria-hidden="true"]')) return '';
    if (el.tagName === 'BR') return '\n';
    if (el.tagName === 'IMG') {
      const address = imageAddress(el);
      if (!address) return '[图片地址不可用]';
      if (!images.includes(address)) images.push(address);
      return `[图片${images.indexOf(address) + 1}]`;
    }
    return Array.from(el.childNodes, walk).join('');
  }
  return normalizeText(walk(element));
}

function stemOf(root: HTMLElement, images: string[]): string {
  // Only a question-owned heading or an unambiguous prompt is sent to an answer source.
  const generic = /^(?:视频(?:内)?(?:测验|测试|题目|习题)|(?:单选|多选|判断)题|请(?:选择|作答))[：:。]?$/u;
  const excluded = `.ans-videoquiz-opt,.tkTopic_title,.tkTopic_oper,.vjs-control-bar,.vjs-modal-dialog,${feedbackSelector}`;
  const selectors = ['[data-question-stem],.ans-videoquiz-question,.ans-videoquiz-stem,.tkItem_title',
    '.ans-videoquiz-title,.ans-videoquiz-tit,legend,[role="heading"],h1,h2,h3,h4,h5,h6', 'p'];
  for (const selector of selectors) {
    const candidates = Array.from(root.querySelectorAll(selector)).filter(el => !el.closest(excluded)
      && !el.querySelector(`.ans-videoquiz-opt,#videoquiz-submit,${feedbackSelector}`) && visible(el));
    const prompts = candidates.filter(el => {
      const text = normalizeText(el.textContent ?? '');
      return (text || el.querySelector('img')) && !generic.test(text);
    });
    if (prompts.length === 1) return content(prompts[0], images);
    if (prompts.length > 1) return '';
  }
  // Accept one unlabeled prompt immediately preceding the options inside a dedicated quiz block.
  const group = root.querySelector('.ans-videoquiz-opt');
  if (group?.parentElement && group.parentElement.id !== 'video') {
    const prompts: Node[] = [];
    for (const node of group.parentElement.childNodes) {
      if (node === group) break;
      const el = node.nodeType === 1 ? node as Element : undefined;
      if (el && (el.matches(excluded) || el.matches('button,input,script,style') || el.querySelector('button,input') || !visible(el))) continue;
      const text = normalizeText(node.textContent ?? '');
      if ((text || el?.querySelector('img')) && !generic.test(text)) prompts.push(node);
    }
    if (prompts.length === 1) return prompts[0].nodeType === 1 ? content(prompts[0] as Element, images) : normalizeText(prompts[0].textContent ?? '');
  }
  return '';
}

function readChoices(root: HTMLElement, images: string[]): Choice[] {
  const choices: Choice[] = [];
  const used = new Set<Element>();
  for (const element of root.querySelectorAll<HTMLElement>(choiceSelector)) {
    if (!visible(element)) continue;
    const label = element.closest('label');
    const row = element.closest('.ans-videoquiz-opt');
    const associated = label?.control;
    const inputSelector = 'input[type="radio"],input[type="checkbox"]';
    const nearby = element.closest('li') ?? element.parentElement;
    const singleInput = nearby && row?.contains(nearby) && nearby.querySelectorAll('label').length === 1
      && nearby.querySelectorAll(inputSelector).length === 1 ? nearby.querySelector<HTMLInputElement>(inputSelector) : null;
    const input = (associated?.matches(inputSelector) && row?.contains(associated)
      ? associated : element.querySelector(inputSelector) ?? singleInput) as HTMLInputElement | null;
    const control = input ?? element.closest<HTMLElement>('[role="radio"],[role="checkbox"]')
      ?? element.querySelector<HTMLElement>('[role="radio"],[role="checkbox"]') ?? element;
    if (used.has(control)) continue;
    used.add(control);
    const raw = content(label ?? element, images);
    const prefix = /^\s*([A-Z])[.．、)）：:]\s*/u.exec(raw);
    const letter = prefix?.[1] ?? String.fromCharCode(65 + choices.length);
    const text = raw.slice(prefix?.[0].length ?? 0).trim();
    const value = control.dataset.optionId || element.dataset.optionId || '';
    const key = JSON.stringify([value, text.replace(/\[图片(\d+)\]/gu, (marker, index) => images[Number(index) - 1] ?? marker)]);
    choices.push({ element, control, input: input ?? undefined, key,
      option: { id: `option-${choices.length + 1}`, label: letter, text } });
  }
  return choices;
}

function kindOf(root: HTMLElement, stem: string, choices: Choice[]): QuestionKind {
  if (choices.length < 2 || choices.length > 26) return 'unsupported';
  const typeLabel = root.querySelector<HTMLElement>('.ans-videoquiz-type,[data-question-type],.ans-videoquiz-title,.ans-videoquiz-tit,.tkTopic_title');
  const hint = [root.dataset.questionType, typeLabel?.dataset.questionType, typeLabel?.textContent?.trim().slice(0, 16), stem.slice(0, 16)].join(' ');
  const types = choices.map(item => item.input?.type ?? item.control.getAttribute('role'));
  const trueFalse = choices.length === 2 && choices.every(item => /^(?:正确|错误|对|错|是|否|√|×|true|false)$/i.test(item.option.text));
  if (/判断题|judgement/i.test(hint) || trueFalse) return 'judgement';
  if (/多选题|多项选择题|multiple/i.test(hint) || types.every(type => type === 'checkbox')) return 'multiple';
  if (/单选题|单项选择题|single/i.test(hint) || types.every(type => type === 'radio')) return 'single';
  return 'unsupported';
}

function inspect(root: HTMLElement) {
  const images: string[] = [];
  // When controls have only the document body in common, keep unrelated page text out of the request.
  const group = root === root.ownerDocument.body ? Array.from(root.querySelectorAll<HTMLElement>('.ans-videoquiz-opt')).find(visible) : undefined;
  const promptRoot = group ? group.closest<HTMLElement>('.ans-videoquiz') ?? group.parentElement : root;
  const stem = promptRoot && promptRoot !== root.ownerDocument.body ? stemOf(promptRoot, images) : '';
  const prompt = JSON.stringify([stem, images]);
  const choices = readChoices(root, images);
  const options = choices.map(choice => choice.option);
  const kind = kindOf(promptRoot ?? root, stem, choices);
  const identityEl = root.querySelector<HTMLElement>('.ans-videoquiz,[data-quiz-id],[data-question-id]') ?? root;
  const identity = identityEl.dataset.questionId || identityEl.dataset.quizId || root.dataset.questionId || root.dataset.quizId || '';
  const key = signature(JSON.stringify([identity, prompt, choices.map(choice => choice.key).sort()]));
  const fingerprint = signature(JSON.stringify([identity, kind, stem, options, images]));
  const question: QuestionSnapshot = { key: `video-quiz:${fingerprint}`, fingerprint, number: '', kind, stem,
    options, images, children: [], fields: [], supported: kind !== 'unsupported' && Boolean(stem)
      && stem.length <= 32_000 && !stem.includes('[图片地址不可用]') && images.length <= 16
      && options.every(option => option.text && option.text.length <= 16_000 && !option.text.includes('[图片地址不可用]')) };
  const submit = Array.from(root.querySelectorAll<HTMLElement>('#videoquiz-submit')).find(visible);
  return { root, question, identity, prompt, key, choices, submit };
}

function choiceState(choice: Choice): boolean | undefined {
  if (choice.input) return choice.input.checked;
  const row = choice.element.closest('li');
  for (const el of [choice.control, choice.element, row && row.querySelectorAll(choiceSelector).length === 1 ? row : null]) {
    if (!el) continue;
    for (const name of ['aria-checked', 'aria-selected', 'data-checked', 'data-selected']) {
      const value = el.getAttribute(name);
      if (value === 'true' || value === 'false') return value === 'true';
    }
    if (el.matches('.checked,.selected,.active,.is-checked,.is-selected')) return true;
  }
  return undefined;
}

type QuizEntry = ReturnType<typeof inspect>;

type NativeAjaxListener = (connection: unknown, value: unknown, request?: unknown) => void;
interface NativeAjax {
  on(event: 'beforerequest' | 'requestcomplete' | 'requestexception', listener: NativeAjaxListener): void;
  un(event: 'beforerequest' | 'requestcomplete' | 'requestexception', listener: NativeAjaxListener): void;
}

interface QuizSubmission {
  baseline: Set<Verdict>;
  nativeVerdict?: Verdict;
  disconnect?: () => void;
}

interface QuizSession {
  entry: QuizEntry;
  abort: AbortController;
  phase: 'ready' | 'querying' | 'selecting' | 'result' | 'passed' | 'manual';
  tried: Set<string>;
  deadline: number;
  initial: boolean;
  retryClicked: boolean;
  continueClicked: boolean;
  sawRewind: boolean;
  closedSince?: number;
  answer?: string[];
  submission?: { wanted: string[]; clicked: Map<string, HTMLElement>; random: boolean; selectedAt: number };
  pending?: QuizSubmission;
  combinations?: Generator<string[]>;
}

const waitLimit = 15_000;
const settleDelay = 150;
const closeReleaseDelay = 600;
const answerKey = (keys: string[]) => JSON.stringify([...keys].sort());

/** Visit each non-empty checkbox combination once, without allocating the full power set. */
function* randomCombinations(keys: string[]): Generator<string[]> {
  const limit = 2 ** keys.length;
  const step = 2 * Math.floor(Math.random() * (limit / 2)) + 1;
  let mask = Math.floor(Math.random() * limit);
  for (let i = 0; i < limit; i++, mask = (mask + step) % limit) {
    if (mask) yield keys.filter((_, index) => (mask & (1 << index)) !== 0);
  }
}

function controlsReady(entry: QuizEntry): boolean {
  return Boolean(entry.submit) && entry.choices.length >= 2 && entry.choices.length <= 26
    && new Set(entry.choices.map(choice => choice.key)).size === entry.choices.length
    && entry.choices.every(choice => !disabled(choice.control) && !disabled(choice.element));
}

/** One watcher belongs to one video. The platform owns submission feedback and when the popup closes. */
export function watchVideoQuiz(doc: Document, options: VideoQuizOptions): { isBlocking(): boolean; dispose(): void } {
  const win = doc.defaultView!;
  let disposed = false;
  let writing = false;
  let blocked = false;
  let message = '';
  let current: QuizSession | undefined;
  let candidate: { key: string; since: number } | undefined;
  let openedAt = 0;
  let unopenedClosedSince: number | undefined;
  let poll: number | undefined;

  function report(next: boolean, text: string): void {
    if (next === blocked && text === message) return;
    blocked = next;
    message = text;
    if (next && poll === undefined) poll = win.setInterval(scan, 200);
    if (!next && poll !== undefined) {
      win.clearInterval(poll);
      poll = undefined;
    }
    options.onState(next, text);
  }

  function reset(): void {
    current?.pending?.disconnect?.();
    current?.abort.abort();
    current = undefined;
    candidate = undefined;
    openedAt = 0;
    unopenedClosedSince = undefined;
  }

  function ownsVideo(): boolean {
    if (disposed) return false;
    if (options.isCurrent && !options.isCurrent()) {
      dispose();
      return false;
    }
    return true;
  }

  function start(entry: QuizEntry, now: number): QuizSession {
    reset();
    current = { entry, abort: new AbortController(), phase: 'ready', tried: new Set(),
      deadline: now + waitLimit, initial: true, retryClicked: false, continueClicked: false, sawRewind: false };
    return current;
  }

  function leaveForUser(quiz: QuizSession, text: string): void {
    quiz.phase = 'manual';
    quiz.submission = undefined;
    quiz.abort.abort();
    report(true, text);
  }

  function click(control: HTMLElement): void {
    if (!ownsVideo() || !control.isConnected) return;
    writing = true;
    try { control.click(); } finally { writing = false; }
  }

  function otherQuestion(quiz: QuizSession, entry: QuizEntry): boolean {
    const previous = quiz.entry;
    if (entry.key === previous.key) return false;
    if (entry.identity && previous.identity && entry.identity !== previous.identity) return true;
    // A partial form can appear during an incorrect-answer transition.
    const keys = new Set(previous.choices.map(choice => choice.key));
    return entry.choices.some(choice => !keys.has(choice.key))
      || Boolean(entry.prompt !== previous.prompt && entry.question.stem && previous.question.stem);
  }

  function pick(quiz: QuizSession, entry: QuizEntry): string[] | undefined {
    const keys = entry.choices.map(choice => choice.key);
    if (entry.question.kind === 'multiple') {
      // Checkbox controls expose independently verifiable checked states.
      if (!entry.choices.every(choice => choice.input?.type === 'checkbox'
        || (choice.control.getAttribute('role') === 'checkbox' && choiceState(choice) !== undefined))) return;
      quiz.combinations ??= randomCombinations([...keys].sort());
      for (let candidate = quiz.combinations.next(); !candidate.done; candidate = quiz.combinations.next()) {
        if (!quiz.tried.has(answerKey(candidate.value))) return candidate.value;
      }
      return;
    }
    const available = keys.filter(key => !quiz.tried.has(answerKey([key])));
    if (available.length) return [available[Math.floor(Math.random() * available.length)]];
  }

  async function query(quiz: QuizSession, entry: QuizEntry): Promise<void> {
    quiz.phase = 'querying';
    const signal = quiz.abort.signal;
    report(true, '正在为视频题请求 AI 答案。');
    try {
      const prepared = await prepareQuestionImages(win, entry.root, entry.question, signal);
      if (current !== quiz || signal.aborted || !ownsVideo()) return;
      const result = await options.resolve?.(prepared, signal);
      const ids = normalizeAnswer(entry.question, result)?.choices;
      quiz.answer = ids?.flatMap(id => entry.choices.find(choice => choice.option.id === id)?.key ?? []);
    } catch {
      // If the quiz is still active, a provider failure uses the same random fallback as an empty answer.
    }
    if (current !== quiz || signal.aborted || !ownsVideo()) return;
    quiz.phase = 'ready';
    quiz.deadline = win.Date.now() + waitLimit;
    scan();
  }

  function waitForVerdict(quiz: QuizSession, boundary: HTMLElement, root: HTMLElement, submit: HTMLElement): void {
    quiz.pending?.disconnect?.();
    const pending: QuizSubmission = { baseline: feedbackOf(boundary, root) };
    quiz.pending = pending;
    const ajax = (win as Window & { Ext?: { Ajax?: NativeAjax } }).Ext?.Ajax;
    if (!submit.closest('.ans-videoquiz .tkTopic_oper')
      || typeof ajax?.on !== 'function' || typeof ajax.un !== 'function') return;

    // Ext reports the same options object at request start and completion. Repeated
    // incorrect answers can leave the old prompt unchanged even after a new reply.
    let request: unknown;
    let submitting = true;
    const before: NativeAjaxListener = (_connection, value) => {
      const params = (value as { params?: { eventid?: unknown; answerContent?: unknown } } | undefined)?.params;
      if (submitting && !request && params?.eventid != null && typeof params.answerContent === 'string') request = value;
    };
    const complete: NativeAjaxListener = (_connection, value, options) => {
      if (!request || options !== request) return;
      detach();
      const text = (value as { responseText?: unknown } | undefined)?.responseText;
      if (typeof text !== 'string' || text.length > 1_000_000) return;
      try {
        const result = JSON.parse(text) as { isRight?: unknown } | null;
        if (typeof result?.isRight !== 'boolean') return;
        pending.nativeVerdict = result.isRight ? 'correct' : 'wrong';
        win.queueMicrotask(scan);
      } catch { /* A reply without a readable verdict leaves the quiz waiting for native feedback. */ }
    };
    const error: NativeAjaxListener = (_connection, _value, options) => {
      if (request && options === request) detach();
    };
    function detach(): void {
      ajax?.un('beforerequest', before);
      ajax?.un('requestcomplete', complete);
      ajax?.un('requestexception', error);
      pending.disconnect = undefined;
    }
    pending.disconnect = detach;
    ajax.on('beforerequest', before);
    ajax.on('requestcomplete', complete);
    ajax.on('requestexception', error);
    win.queueMicrotask(() => { submitting = false; if (!request && pending.disconnect) detach(); });
  }

  function select(quiz: QuizSession, entry: QuizEntry, boundary: HTMLElement, now: number): void {
    const selection = quiz.submission;
    if (!selection) return;
    const { wanted, clicked } = selection;
    const wantedKeys = new Set(wanted);
    const states = entry.choices.map(choice => [choice, choiceState(choice)] as const);
    const marked = states.some(([, state]) => state === true);
    const chosen = states.filter(([choice, state]) => state ?? (!marked && clicked.get(choice.key) === choice.element));
    if (chosen.length === wanted.length && chosen.every(([choice]) => wantedKeys.has(choice.key))
      && entry.submit && !disabled(entry.submit) && now >= selection.selectedAt + 120) {
      const submit = entry.submit;
      quiz.tried.add(answerKey(wanted));
      waitForVerdict(quiz, boundary, entry.root, submit);
      quiz.submission = undefined;
      quiz.phase = 'result';
      quiz.deadline = now + waitLimit;
      report(true, selection.random ? '已随机作答，等待本次提交结果。' : '已提交 AI 答案，等待本次提交结果。');
      click(submit);
      return;
    }
    const multiple = entry.question.kind === 'multiple';
    for (const [choice, state] of states) {
      const desired = wantedKeys.has(choice.key);
      if ((!desired && (!multiple || state !== true)) || (desired && state === true)
        || clicked.get(choice.key) === choice.element) continue;
      // Re-read controls after each click; the player can replace its form synchronously.
      clicked.set(choice.key, choice.element);
      selection.selectedAt = now;
      click(choice.element);
      return;
    }
  }

  function retryControl(boundary: HTMLElement, root?: HTMLElement): HTMLElement | undefined {
    const candidates = Array.from(boundary.querySelectorAll<HTMLElement>(retrySelector)).filter(control =>
      visible(control) && isRetry(control) && (control.closest(quizFeedbackSelector + ',.ans-videoquiz')
        || control.dataset.quizAction === 'retry' || (root && root !== boundary && root.contains(control))));
    return candidates.length === 1 ? candidates[0] : undefined;
  }

  function readVerdict(quiz: QuizSession, boundary: HTMLElement, root: HTMLElement | undefined, now: number): void {
    const pending = quiz.pending;
    if (!pending) return;
    const feedback = feedbackOf(boundary, root);
    for (const verdict of pending.baseline) {
      if (!feedback.has(verdict)) pending.baseline.delete(verdict);
    }
    const results = Array.from(feedback).filter(verdict => !pending.baseline.has(verdict));
    const verdict = pending.nativeVerdict ?? (results.length === 1 ? results[0] : undefined);
    if (!verdict) return;
    pending.disconnect?.();
    quiz.pending = undefined;
    if (verdict === 'correct') {
      quiz.phase = 'passed';
      report(true, '视频题已答对，正在等待播放器结束弹题。');
    } else if (quiz.phase !== 'manual') {
      quiz.phase = 'ready';
      quiz.retryClicked = false;
      quiz.deadline = now + waitLimit;
      report(true, '本次视频题答错，等待播放器允许重答。');
    }
  }

  function hasForm(root: HTMLElement): boolean {
    return Array.from(root.querySelectorAll(`#videoquiz-submit,${choiceSelector}`)).some(visible);
  }

  function hasContinueControl(boundary: HTMLElement, root: HTMLElement | undefined): boolean {
    const scope = root ?? boundary;
    return Array.from(scope.querySelectorAll<HTMLElement>('#videoquiz-continue')).some(visible);
  }

  function isPopupGone(boundary: HTMLElement, root: HTMLElement | undefined, open: boolean): boolean {
    const dialog = root?.closest('[role="dialog"],[role="alertdialog"],[aria-modal="true"]');
    return !open && !retryControl(boundary, root) && !hasContinueControl(boundary, root) && (!dialog || !visible(dialog));
  }

  function scan(): void {
    if (!ownsVideo() || writing) return;
    const boundary = playerBoundary(doc);
    if (!boundary) return;
    const now = win.Date.now();
    const root = regionOf(boundary);
    const open = hasForm(root ?? boundary);
    const entry = open && root ? inspect(root) : undefined;
    if (open && !blocked) {
      openedAt = now;
      unopenedClosedSince = undefined;
      report(true, '检测到视频内题目，正在等待题目就绪。');
    }

    let quiz = current;
    let freshQuestion = entry && (!quiz || otherQuestion(quiz, entry));
    if (quiz && !freshQuestion) {
      if (hasRewindFeedback(boundary)) quiz.sawRewind = true;
      readVerdict(quiz, boundary, root, now);
    }
    // The next occurrence may reuse the exact same question content. A passed
    // form that has been detached cannot own the fresh replacement.
    if (quiz?.phase === 'passed' && entry?.submit && !quiz.entry.root.isConnected && quiz.entry.root !== entry.root) {
      freshQuestion = true;
    }
    const popupGone = isPopupGone(boundary, root, open);
    if (quiz?.phase === 'passed' && !freshQuestion) {
      const next = root?.querySelector<HTMLElement>('#videoquiz-continue');
      if (next && visible(next)) {
        if (!quiz.continueClicked && !disabled(next) && options.canAutoContinue?.()) {
          quiz.continueClicked = true;
          click(next);
        } else if (!quiz.continueClicked) report(true, '视频题已答对，请在播放器中点击继续。');
        return;
      }
      if (popupGone) {
        reset();
        report(false, '视频题已通过，播放器已结束弹题。');
        return;
      }
    }
    // Platform rewind (#spanNotBack / #spanNotBackPoint) or manual dismissal closes the
    // quiz without reaching 'passed'. Release playback after a short debounce to avoid deadlock.
    if (quiz && quiz.phase !== 'passed' && quiz.phase !== 'querying' && !freshQuestion) {
      if (popupGone) {
        quiz.closedSince ??= now;
        if (now >= quiz.closedSince + closeReleaseDelay) {
          const rewind = quiz.sawRewind;
          reset();
          report(false, rewind ? '视频题答错，平台已关闭弹题并要求回看片段。' : '视频题弹窗已关闭，恢复播放。');
          return;
        }
      } else {
        quiz.closedSince = undefined;
      }
    }

    if (freshQuestion && entry && controlsReady(entry)) {
      if (candidate?.key !== entry.key) candidate = { key: entry.key, since: now };
      if (now >= candidate.since + settleDelay) quiz = start(entry, now);
      else return;
    } else {
      candidate = undefined;
    }
    if (!quiz) {
      if (blocked && popupGone) {
        unopenedClosedSince ??= now;
        if (now >= unopenedClosedSince + closeReleaseDelay) {
          reset();
          report(false, '视频题弹窗已关闭，恢复播放。');
          return;
        }
      } else {
        unopenedClosedSince = undefined;
      }
      if (blocked && now >= openedAt + waitLimit) report(true, '视频题控件尚未就绪，请在播放器中处理。');
      return;
    }
    if (quiz.phase === 'manual' || quiz.phase === 'passed' || quiz.phase === 'querying') return;
    if (now >= quiz.deadline) {
      leaveForUser(quiz, '等待视频题反馈或重答控件超时，请在播放器中处理。');
      return;
    }
    if (quiz.phase === 'result' || freshQuestion && quiz.entry !== entry) return;

    const retry = quiz.tried.size ? retryControl(boundary, root) : undefined;
    if (quiz.phase === 'ready' && retry) {
      if (!quiz.retryClicked && !disabled(retry) && ownsVideo()) {
        quiz.retryClicked = true;
        click(retry);
      }
      return;
    }

    const live = entry;
    if (!live || live.key !== quiz.entry.key || !controlsReady(live)) return;
    quiz.entry = live;
    if (quiz.phase === 'selecting') { select(quiz, live, boundary, now); return; }

    if (quiz.initial) {
      if (live.choices.some(choice => choiceState(choice) === true)) {
        leaveForUser(quiz, '视频题已有选择，请在播放器中确认。');
        return;
      }
      quiz.initial = false;
      if (options.mode === 'answer' && options.resolve && live.question.supported) {
        void query(quiz, live);
        return;
      }
    }
    const answer = quiz.answer;
    quiz.answer = undefined;
    const wanted = answer?.length ? answer : pick(quiz, live);
    if (!wanted) {
      leaveForUser(quiz, '没有可继续自动尝试的视频题答案，请在播放器中处理。');
      return;
    }
    quiz.phase = 'selecting';
    quiz.deadline = now + waitLimit;
    quiz.submission = { wanted, clicked: new Map(), random: !answer?.length, selectedAt: now };
    select(quiz, live, boundary, now);
  }

  function onInteraction(event: Event): void {
    const target = event.target as Element | null;
    if (writing || !target?.closest || !ownsVideo()) return;
    const boundary = playerBoundary(doc);
    if (!boundary) return;
    const root = regionOf(boundary);
    const control = target.closest<HTMLElement>(retrySelector);
    const retry = control && control === retryControl(boundary, root);
    if (!retry && (!root?.contains(target) || !target.closest('.ans-videoquiz-opt,#videoquiz-submit'))) return;
    const entry = root && hasForm(root) ? inspect(root) : undefined;
    let quiz = current;
    if (entry && (!quiz || controlsReady(entry) && otherQuestion(quiz, entry))) quiz = start(entry, win.Date.now());
    if (!quiz || quiz.phase === 'passed') return;
    const submit = target.closest<HTMLElement>('#videoquiz-submit');
    if (event.type === 'click' && root && submit) {
      waitForVerdict(quiz, boundary, root, submit);
    }
    leaveForUser(quiz, '已保留你在播放器中的操作，等待视频题结束。');
  }

  const observer = new win.MutationObserver(records => {
    const relevant = records.some(record => {
      const element = record.target.nodeType === 1 ? record.target as Element : record.target.parentElement;
      if (element?.closest(quizMarker)) return true;
      if (record.type === 'attributes') return Boolean(element?.querySelector(quizMarker));
      return [...record.addedNodes, ...record.removedNodes].some(node => node.nodeType === 1
        && ((node as Element).matches(quizMarker) || (node as Element).querySelector(quizMarker)));
    });
    if (relevant) scan();
  });
  function dispose(): void {
    if (disposed) return;
    disposed = true;
    reset();
    if (poll !== undefined) win.clearInterval(poll);
    observer.disconnect();
    doc.removeEventListener('click', onInteraction, true);
    doc.removeEventListener('change', onInteraction, true);
    options.signal.removeEventListener('abort', dispose);
  }
  if (options.signal.aborted) dispose();
  else {
    doc.addEventListener('click', onInteraction, true);
    doc.addEventListener('change', onInteraction, true);
    options.signal.addEventListener('abort', dispose, { once: true });
    observer.observe(doc, { childList: true, characterData: true, subtree: true, attributes: true,
      attributeFilter: ['class', 'style', 'hidden', 'disabled', 'aria-hidden', 'aria-checked', 'aria-selected', 'data-checked',
        'data-selected', 'aria-disabled', 'data-question-id', 'data-quiz-id', 'data-quiz-result'] });
    scan();
  }
  return { isBlocking: () => {
    if (!ownsVideo()) return false;
    if (blocked) return true;
    const boundary = playerBoundary(doc);
    return Boolean(boundary && hasForm(regionOf(boundary) ?? boundary));
  }, dispose };
}
