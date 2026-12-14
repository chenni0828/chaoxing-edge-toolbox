import { abortableDelay } from '../answer-pacing/scheduler';
import { disabled, normalizeText, visible, type QuestionEntry, type TextControl } from './adapters/shared';
import type { BlankSaveResult } from './types';

type Status = BlankSaveResult['status'];
const buttonSelector = '.savebtndiv .saveButtonClass';
const handler = /^\s*saveQuestion\s*\(\s*(['"]?)(\d+)\1\s*,\s*(['"]?)(\d+)\3\s*\)\s*;?\s*$/;

/** A blank has its own id, distinct from the question id even on a single-blank question. */
function saveButton(entry: QuestionEntry, field: TextControl, slot: Element): HTMLElement | undefined {
  if (!slot.isConnected || slot.closest('.questionLi') !== entry.root || !slot.contains(field.element)
      || entry.texts.filter(item => slot.contains(item.element)).length !== 1
      || (field.editor && (!field.editor.iframe || !slot.contains(field.editor.iframe)))) return;
  const buttons = slot.querySelectorAll<HTMLElement>(buttonSelector);
  if (buttons.length !== 1) return;
  const button = buttons[0];
  if (button.closest('.sub_que_div') !== slot || !button.matches('a,button[type=button],input[type=button]')
      || !/^(?:#|javascript:\s*(?:void\(0\))?;?)?$/i.test(button.getAttribute('href')?.trim() ?? '')
      || normalizeText(button.textContent || button.getAttribute('value') || '') !== '保存') return;
  const args = handler.exec(button.getAttribute('onclick') ?? '');
  const questionId = /^sigleQuestionDiv_(\d+)$/.exec(entry.root.id)?.[1] ?? entry.sourceId;
  if (!args || args[2] !== questionId || button.id !== 'save_' + args[4]
      || slot.ownerDocument.querySelectorAll('#' + button.id).length !== 1) return;
  return button;
}

function feedback(slot: Element): Map<Element, string> {
  const local = slot.querySelectorAll('.savebtndiv, .savebtndiv > *, [role=status], [role=alert]');
  const notices = slot.ownerDocument.querySelectorAll('#successTip, #worktoast #toastcontent, .layui-layer-content, .ui-dialog-content');
  const messages = new Map<Element, string>();
  for (const node of [...local, ...notices]) {
    const owner = node.closest('.sub_que_div');
    if ((owner ? owner !== slot : node.closest('.questionLi')) || node.closest('.edui-editor, [data-cx-toolbox], #cx-toolbox-root') || !visible(node)) continue;
    messages.set(node, normalizeText(node.textContent ?? ''));
  }
  return messages;
}

function available(button: HTMLElement): boolean {
  return visible(button) && !disabled(button) && !button.hasAttribute('disabled')
    && !button.closest('[inert],.disabled') && button.ownerDocument.defaultView?.getComputedStyle(button).pointerEvents !== 'none';
}

async function saveOne(entry: QuestionEntry, index: number, guard: () => QuestionEntry, signal: AbortSignal, deadline: number): Promise<Status> {
  const field = entry.texts[index];
  const slot = field.element.closest('.sub_que_div');
  if (!slot || !visible(slot)) return 'unavailable';
  const button = saveButton(entry, field, slot);
  if (!button) return 'unavailable';
  const buttonId = button.id;
  const verify = () => {
    const live = guard();
    const current = live.texts[index];
    if (!live.isBlank || current?.element !== field.element || current.editor !== field.editor
        || current.element.closest('.sub_que_div') !== slot || button.id !== buttonId || saveButton(live, current, slot) !== button) {
      throw new Error('填空题的编辑框或保存按钮已变化，已停止自动保存，请核对页面。');
    }
  };
  verify();
  // UEditor keeps the native save button hidden until the editing surface is activated.
  const input = field.editor?.body ?? field.element;
  try {
    if (field.editor?.focus) field.editor.focus();
    else input.focus({ preventScroll: true });
    if (!available(button)) input.click();
  } catch { return 'unavailable'; }
  const showBy = Math.min(deadline, Date.now() + 1500);
  while (!available(button) && Date.now() < showBy) await abortableDelay(80, signal);
  verify();
  if (!available(button) || Date.now() >= deadline) return 'unavailable';

  const before = feedback(slot);
  try { button.click(); } catch { return 'failed'; }
  const confirmBy = Math.min(deadline, Date.now() + 2500);
  do {
    signal.throwIfAborted();
    const messages = feedback(slot);
    for (const [node, text] of messages) {
      if (before.get(node) === text) continue;
      if (/^(?:答案)?保存失败/.test(text)) return 'failed';
      if (/^(?:答案)?(?:保存成功|已保存)[！!。]?$/.test(text)) return 'saved';
    }
    await abortableDelay(100, signal);
  } while (Date.now() < confirmBy);
  // Closing a button or updating the editor is not an acknowledgement from the platform.
  return 'unconfirmed';
}

export async function saveChangedBlanks(
  entry: QuestionEntry, changed: number[], enabled: boolean, signal: AbortSignal, guard: () => QuestionEntry,
): Promise<BlankSaveResult[]> {
  const results: BlankSaveResult[] = [];
  // Leave room for the final answer check and the frame response before the broker timeout.
  const deadline = Date.now() + 28000;
  for (const index of changed) {
    signal.throwIfAborted();
    const status = !enabled ? 'manual' : Date.now() >= deadline ? 'unavailable' : await saveOne(entry, index, guard, signal, deadline);
    results.push({ field: index + 1, status });
  }
  if (enabled) guard();
  return results;
}
