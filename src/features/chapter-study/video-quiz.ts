import { disabled, imageAddress, normalizeText, signature, visible } from '../question-answer/adapters/shared';
import { prepareQuestionImages } from '../question-answer/images';
import { normalizeAnswer } from '../question-answer/normalize';
import type { ApplicableAnswer, PreparedQuestion, QuestionKind, QuestionOption, QuestionSnapshot } from '../question-answer/types';

export type VideoQuizResolver = (prepared: PreparedQuestion, signal: AbortSignal) => Promise<ApplicableAnswer | undefined>;

interface VideoQuizOptions {
  signal: AbortSignal;
  isCurrent?: () => boolean;
  mode: 'random' | 'answer';
  resolve?: VideoQuizResolver;
  onState(blocked: boolean, message: string): void;
}

interface Choice {
  element: HTMLElement;
  control: HTMLElement;
  input?: HTMLInputElement;
  option: QuestionOption;
}

const choiceSelector = '.ans-videoquiz-opt label,.ans-videoquiz-opt [role="radio"],.ans-videoquiz-opt [role="checkbox"]';
const feedbackSelector = '.ans-videoquiz-result,.ans-videoquiz-feedback,[data-quiz-result],[role="status"],[role="alert"]';

function regionOf(doc: Document): HTMLElement | undefined {
  const player = doc.querySelector<HTMLElement>('#video');
  if (!player) return;
  // In the dedicated player document the platform can mount controls beside the video.
  const boundary = /\/ananas\/modules\/video\//.test(doc.location.pathname) && doc.querySelectorAll('#video').length === 1 ? doc.body : player;
  const overlays = Array.from(boundary.querySelectorAll<HTMLElement>('.ans-videoquiz')).filter(el => visible(el)
    && Array.from(el.querySelectorAll(`#videoquiz-submit,${choiceSelector},${feedbackSelector}`)).some(visible));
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

function hasResult(region: HTMLElement): boolean {
  return Array.from(region.querySelectorAll(feedbackSelector)).some(node => visible(node)
    && /(?:回答|作答|答题)(?:正确|错误|成功|完成)|答对了|答错了|正确答案[：:]|^(?:正确|错误)[！!。]?$/u.test(node.textContent?.trim() ?? ''));
}

function currentPopup(doc: Document): HTMLElement | undefined {
  const region = regionOf(doc);
  if (region && !hasResult(region)) return region;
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
  const excluded = `.ans-videoquiz-opt,.vjs-control-bar,.vjs-modal-dialog,${feedbackSelector}`;
  const selectors = ['[data-question-stem],.ans-videoquiz-question,.ans-videoquiz-stem',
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
    choices.push({ element, control, input: input ?? undefined,
      option: { id: `option-${choices.length + 1}`, label: letter, text: raw.slice(prefix?.[0].length ?? 0).trim() } });
  }
  return choices;
}

function kindOf(root: HTMLElement, stem: string, choices: Choice[]): QuestionKind {
  if (choices.length < 2 || choices.length > 26) return 'unsupported';
  const typeLabel = root.querySelector<HTMLElement>('.ans-videoquiz-type,[data-question-type],.ans-videoquiz-title,.ans-videoquiz-tit');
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
  const choices = readChoices(root, images);
  const options = choices.map(choice => choice.option);
  const kind = kindOf(promptRoot ?? root, stem, choices);
  const identityEl = root.querySelector<HTMLElement>('.ans-videoquiz,[data-quiz-id],[data-question-id]') ?? root;
  const identity = identityEl.dataset.questionId || identityEl.dataset.quizId || root.dataset.questionId || root.dataset.quizId || '';
  const fingerprint = signature(JSON.stringify([identity, kind, stem, options, images]));
  const question: QuestionSnapshot = { key: `video-quiz:${fingerprint}`, fingerprint, number: '', kind, stem,
    options, images, children: [], fields: [], supported: kind !== 'unsupported' && Boolean(stem)
      && stem.length <= 32_000 && !stem.includes('[图片地址不可用]') && images.length <= 16
      && options.every(option => option.text && option.text.length <= 16_000 && !option.text.includes('[图片地址不可用]')) };
  const submit = Array.from(root.querySelectorAll<HTMLElement>('#videoquiz-submit')).find(visible);
  return { root, question, choices, submit };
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

/** One watcher belongs to one video. The platform owns submission feedback and when the popup closes. */
export function watchVideoQuiz(doc: Document, options: VideoQuizOptions): { isBlocking(): boolean; dispose(): void } {
  const win = doc.defaultView!;
  let disposed = false;
  let writing = false;
  let blocked = false;
  let message = '';
  let current: { root: HTMLElement; fingerprint: string; abort: AbortController; started: boolean; applying: boolean;
    submission?: { wanted: string[]; clicked: Map<string, HTMLElement>; random: boolean } } | undefined;
  let timer: number | undefined;
  let submitted: string | undefined;

  function report(next: boolean, text: string): void {
    if (next === blocked && text === message) return;
    blocked = next;
    message = text;
    options.onState(next, text);
  }

  function reset(): void {
    if (timer !== undefined) win.clearTimeout(timer);
    timer = undefined;
    current?.abort.abort();
    current = undefined;
  }

  function ownsVideo(): boolean {
    if (disposed) return false;
    if (options.isCurrent && !options.isCurrent()) {
      dispose();
      return false;
    }
    return true;
  }

  function leaveForUser(text: string): void {
    if (!current) return;
    current.started = true;
    current.abort.abort();
    report(true, text);
  }

  function confirmSelection(entry: ReturnType<typeof inspect>): void {
    if (!current?.submission || current.abort.signal.aborted) return;
    const { wanted, clicked, random } = current.submission;
    const marked = entry.choices.some(choice => choiceState(choice) === true);
    const chosen = entry.choices.filter(choice => {
      const state = choiceState(choice);
      return state ?? (!marked && clicked.get(choice.option.id) === choice.element);
    }).map(choice => choice.option.id);
    if (chosen.length !== wanted.length || !wanted.every(id => chosen.includes(id))) {
      report(true, '正在等待播放器确认视频题的选中状态，也可手动处理。');
      return;
    }
    if (!entry.submit || !visible(entry.submit) || disabled(entry.submit)) {
      report(true, '视频题已选择，等待播放器启用提交按钮。');
      return;
    }
    current.submission = undefined;
    const signal = current.abort.signal;
    report(true, random ? '已随机选择，等待视频题提交结果。' : '已按查询答案选择，等待视频题提交结果。');
    const next = live(entry, signal);
    if (!next?.submit || disabled(next.submit)) return;
    submitted = current.fingerprint;
    writing = true;
    try { next.submit.click(); } finally { writing = false; }
  }

  function scan(): void {
    if (!ownsVideo()) return;
    const root = regionOf(doc);
    if (!root || hasResult(root)) {
      reset();
      if (!root) submitted = undefined;
      if (blocked) report(false, '视频内题目已关闭或已显示结果。');
      return;
    }
    const entry = inspect(root);
    if (current?.root !== root || current.fingerprint !== entry.question.fingerprint) {
      reset();
      if (submitted !== entry.question.fingerprint) submitted = undefined;
      current = { root, fingerprint: entry.question.fingerprint, abort: new AbortController(), started: false, applying: false };
      report(true, '检测到视频内题目，正在等待题目就绪。');
    }
    if (current.abort.signal.aborted) return;
    if (current.submission) { confirmSelection(entry); return; }
    if (current.applying || !entry.submit || !visible(entry.submit) || entry.choices.length < 2) return;
    if (submitted === current.fingerprint) { leaveForUser('该视频题已处理，请在播放器中查看结果。'); return; }
    if (entry.choices.some(choice => choiceState(choice))) { leaveForUser('视频内题目已有选择，请在播放器中确认。'); return; }
    if (current.started) return;
    if (entry.choices.some(choice => disabled(choice.control) || disabled(choice.element))) return;
    current.started = true;
    const attempt = current;
    // Wait through the initial render so a prompt mounted just after its controls is included.
    timer = win.setTimeout(() => { timer = undefined; void answer(entry, attempt.abort.signal); }, 150);
  }

  function live(entry: ReturnType<typeof inspect>, signal: AbortSignal): ReturnType<typeof inspect> | undefined {
    if (!ownsVideo() || signal.aborted || currentPopup(doc) !== entry.root) return;
    const next = inspect(entry.root);
    if (next.question.fingerprint !== entry.question.fingerprint || !next.submit || !visible(next.submit)
      || next.choices.some(choice => disabled(choice.control) || disabled(choice.element))) return;
    return next;
  }

  function waitForControls(signal: AbortSignal): Promise<void> {
    return new Promise(resolve => {
      const finish = () => { win.clearTimeout(timeout); signal.removeEventListener('abort', finish); resolve(); };
      const timeout = win.setTimeout(finish, 120);
      signal.addEventListener('abort', finish, { once: true });
      if (signal.aborted) finish();
    });
  }

  async function answer(entry: ReturnType<typeof inspect>, signal: AbortSignal): Promise<void> {
    try {
      let ids: string[] | undefined;
      if (!live(entry, signal)) return;
      if (options.mode === 'answer' && options.resolve && entry.question.supported) {
        report(true, '正在查询视频内题目的答案。');
        try {
          const prepared = await prepareQuestionImages(win, entry.root, entry.question, signal);
          if (!live(entry, signal)) return;
          ids = normalizeAnswer(entry.question, await options.resolve(prepared, signal))?.choices;
        } catch (error) {
          if (signal.aborted) return;
          if ((error as Error)?.name === 'AbortError') { leaveForUser('视频内题目查询已取消，请在播放器中处理。'); return; }
        }
      }
      let next = live(entry, signal);
      if (!next) return;
      if (next.choices.some(choice => choiceState(choice))) { leaveForUser('视频内题目已有选择，请在播放器中确认。'); return; }
      const random = !ids?.length;
      const wanted = ids?.length ? ids : [next.choices[Math.floor(Math.random() * next.choices.length)].option.id];
      current!.applying = true;
      const clicked = new Map<string, HTMLElement>();
      for (const id of wanted) {
        next = live(entry, signal);
        const choice = next?.choices.find(item => item.option.id === id);
        if (!choice) return;
        if (!choiceState(choice)) {
          writing = true;
          try { choice.element.click(); } finally { writing = false; }
          clicked.set(id, choice.element);
        }
      }
      // Some players update aria-checked or enable the submit button on their next render.
      await waitForControls(signal);
      next = live(entry, signal);
      if (!next) return;
      current!.submission = { wanted, clicked, random };
      confirmSelection(next);
    } catch {
      if (!disposed && !signal.aborted) leaveForUser('视频内题目控件已变化，请在播放器中处理。');
    }
  }

  function onInteraction(event: Event): void {
    const target = event.target as Element | null;
    if (writing || !target?.closest?.('.ans-videoquiz-opt,#videoquiz-submit')) return;
    const root = currentPopup(doc);
    if (!root?.contains(target)) return;
    scan();
    if (current?.root === root) leaveForUser('已保留你在播放器中的操作，等待视频题结束。');
  }

  const observer = new win.MutationObserver(records => {
    // Video.js updates its progress bar frequently. Only inspect changes in or above a quiz.
    const relevant = records.some(record => {
      const element = record.target.nodeType === 1 ? record.target as Element : record.target.parentElement;
      if (element?.closest('.ans-videoquiz,.ans-videoquiz-opt,#videoquiz-submit')) return true;
      if (current?.root.contains(element) && !element?.closest('.vjs-control-bar,video')) return true;
      const marker = '.ans-videoquiz,.ans-videoquiz-opt,#videoquiz-submit';
      if (record.type === 'attributes') return Boolean(element?.querySelector(marker));
      const structuralMarker = `${marker},video,audio`;
      return [...record.addedNodes, ...record.removedNodes].some(node => node.nodeType === 1
        && ((node as Element).matches(structuralMarker) || (node as Element).querySelector(structuralMarker)));
    });
    if (relevant) scan();
  });
  function dispose(): void {
    if (disposed) return;
    disposed = true;
    reset();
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
      attributeFilter: ['class', 'style', 'hidden', 'disabled', 'aria-hidden', 'aria-checked', 'aria-selected', 'data-checked', 'data-selected', 'aria-disabled', 'data-question-id', 'data-quiz-id'] });
    scan();
  }
  return { isBlocking: () => ownsVideo() && Boolean(currentPopup(doc)), dispose };
}
