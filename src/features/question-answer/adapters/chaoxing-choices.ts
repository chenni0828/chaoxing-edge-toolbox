import { visible } from './shared';

// On exam pages .stem_answer wraps both legitimate choice rows and editable answers.
// Only the row-specific readers below may look through that outer wrapper.
const excludedAreas = 'script,style,noscript,iframe,textarea,input,select,[contenteditable],[role=textbox],.edui-editor,[data-cx-toolbox],#cx-toolbox-root,.studentAnswer,.student-answer,.Py_answer,.mark_answer,.answer-analysis,.answerAnalysis,.analysis,.reference-answer,.colorShallow,.question-type,.question-number,.asFlagBtn';
const answerShell = '.stem_answer,.stem_answer2';
export const excludedQuestionContent = `${excludedAreas},${answerShell},button`;
const choiceRows = 'li,.answer_item,.answerItem';
export const choiceInputs = 'input[type=radio],input[type=checkbox]';
const choiceLabel = '.before,.answerTag,.option-letter';
const markers = '.saveSingleSelect,.saveMultiSelect,.num_option,.num_option_dx';
const optionExclusions = `${excludedAreas},.answer-editor,.answerEditor,.answer-content,.answer,.maskBox,.proceduralQue,.codeEditWrap,.CodeMirror`;

export function examChoiceBodies(root: Element): HTMLElement[] {
  return Array.from(root.querySelectorAll<HTMLElement>('.answerBg .answer_p')).filter(body =>
    body.closest('.questionLi') === root && !body.closest(`${optionExclusions},[hidden],[aria-hidden="true"]`));
}

export function choiceState(element: HTMLElement, root: Element): Element {
  const row = element.closest(choiceRows);
  if (row && row !== root && root.contains(row)) return row;
  const parent = element.parentElement;
  return parent && parent !== root && parent.querySelectorAll('.answer_p').length <= 1 ? parent : element;
}

export function choiceLetter(state: Element, bodyText: string, index: number): string {
  // The data attribute stores the original letter even when the page shuffles choices.
  const marker = state.querySelector<HTMLElement>(markers);
  const label = state.querySelector<HTMLElement>(choiceLabel);
  const displayed = (marker?.innerText ?? marker?.textContent ?? '').trim();
  if (/^[A-Z][.．、:：)）]?$/.test(displayed)) return displayed[0];
  const printed = /^\s*([A-Z])(?:[.．、:：)）]|\s|$)/.exec(label?.textContent ?? bodyText)?.[1];
  const original = marker?.getAttribute('data') ?? '';
  return printed ?? (/^[A-Z]$/.test(original) ? original : String.fromCharCode(65 + index));
}

function examChoiceBoundary(body: Element, root: Element): Element {
  const row = body.closest(choiceRows);
  if (row && row !== root && root.contains(row)) return row;
  const group = body.closest('.answerBg');
  return group && root.contains(group) ? group : body;
}

export function examChoiceImages(root: Element, bodies: HTMLElement[]): Set<Element> {
  const images = root.querySelectorAll('img');
  if (!images.length) return new Set();
  const rows = bodies.map(body => examChoiceBoundary(body, root));
  return new Set(Array.from(images).filter(image => {
    const group = image.closest('.answerBg');
    const row = rows.find(candidate => candidate.contains(image));
    if (!(group && root.contains(group)) && !row) return false;
    const shell = image.closest(answerShell);
    if (shell && !shell.contains(row ?? group)) return false;
    if (image.closest('.questionLi') !== root || image.closest(`${optionExclusions},${choiceLabel},.ri,.wr`) || !visible(image)) return false;
    // A selected row or a button can itself contain the option body.
    const control = image.closest(`button,${markers},[class^="check_answer"],[class*=" check_answer"]`);
    return !control || control.matches('.answer_p') || Boolean(control.querySelector('.answer_p'));
  }));
}

/** Read the clickable body and its adjacent illustrations in document order. */
export function examChoiceParts(body: HTMLElement, root: Element, remaining: Set<Element>): Element[] {
  const boundary = examChoiceBoundary(body, root);
  let scope: Element = body;
  while (scope !== boundary) {
    const parent = scope.parentElement!;
    if (parent.querySelectorAll('.answer_p').length !== 1 || parent.querySelectorAll(choiceInputs).length > 1
        || parent.querySelectorAll('.saveSingleSelect[data],.saveMultiSelect[data]').length > 1) break;
    scope = parent;
  }
  if (scope === body) return [body];
  return Array.from(scope.querySelectorAll('.answer_p,img')).filter(part =>
    part === body || (remaining.has(part) && !body.contains(part)));
}
