import { readAnswerPacing, saveAnswerPacing, subscribeAnswerPacing } from './client';
import { defaultAnswerPacing, validateAnswerPacing, type AnswerPacingPreferences } from './types';

export function mountPacingSettings(root: HTMLElement): () => void {
  root.innerHTML = `<div class="card"><div class="section-heading"><h2>答题速度</h2><p>请求间隔按两次请求的开始时间计算。言溪和 AI 分别计时，同一服务的请求间隔由所有标签页共享。</p></div>
    <form class="settings-form">
      <div class="field"><label for="pacing-bank">言溪请求最小间隔（秒）</label><input id="pacing-bank" type="number" min="1" step="any" required disabled></div>
      <div class="field"><label for="pacing-ai">AI 请求最小间隔（秒）</label><input id="pacing-ai" type="number" min="1" step="any" required disabled></div>
      <div class="field"><label for="pacing-fill">每题最低处理时间（秒）</label><input id="pacing-fill" type="number" min="0" step="any" aria-describedby="pacing-fill-help" required disabled><p class="field-help" id="pacing-fill-help">默认 0 秒，答案就绪后无需额外等待。设为正值时，从开始处理本题计时，排队和接口耗时都计入；同一标签页的连续填写也受该间隔限制。</p></div>
      <div class="pacing-actions">
        <button class="primary" type="submit" aria-describedby="pacing-save-help" disabled>保存速度设置</button>
        <p class="field-help" id="pacing-save-help">保存后会暂停正在进行的答题。</p>
      </div>
      <p class="feedback" role="status" aria-live="polite">正在读取速度设置…</p>
    </form></div>`;
  const form = root.querySelector('form')!;
  const bank = root.querySelector<HTMLInputElement>('#pacing-bank')!;
  const ai = root.querySelector<HTMLInputElement>('#pacing-ai')!;
  const fill = root.querySelector<HTMLInputElement>('#pacing-fill')!;
  const status = root.querySelector<HTMLElement>('[role="status"]')!;
  const button = root.querySelector('button')!;
  let disposed = false;
  let saving = false;
  let revision = 0;
  function setStatus(message: string, error = false) {
    status.hidden = !message;
    status.dataset.kind = error ? 'error' : 'info';
    status.textContent = message;
  }
  function show(value: AnswerPacingPreferences) {
    bank.value = String(value.bankIntervalMs / 1000); ai.value = String(value.aiIntervalMs / 1000); fill.value = String(value.minimumQuestionMs / 1000);
  }
  function disable(value: boolean) { for (const input of [bank, ai, fill]) input.disabled = value; button.disabled = value; }
  async function load() {
    const own = ++revision;
    try {
      const value = await readAnswerPacing();
      if (disposed || revision !== own) return;
      show(value); disable(false); setStatus('');
    } catch { if (!disposed && revision === own) { setStatus('读取失败，请重新打开设置页。', true); disable(true); } }
  }
  const submit = (event: SubmitEvent) => {
    event.preventDefault(); if (saving || disposed) return;
    const preferences = { ...defaultAnswerPacing(), bankIntervalMs: Number(bank.value) * 1000, aiIntervalMs: Number(ai.value) * 1000, minimumQuestionMs: Number(fill.value) * 1000 };
    try { validateAnswerPacing(preferences); } catch (error) { setStatus((error as Error).message, true); return; }
    saving = true; ++revision; disable(true);
    setStatus('正在保存速度设置…');
    void saveAnswerPacing(preferences).then(() => { if (!disposed) setStatus('速度设置已保存，点击开始继续答题。'); })
      .catch(() => { if (!disposed) setStatus('保存失败，请重试。', true); })
      .finally(() => { saving = false; if (!disposed) disable(false); });
  };
  form.addEventListener('submit', submit);
  const unsubscribe = subscribeAnswerPacing(() => { if (!saving) void load(); });
  void load();
  return () => { disposed = true; unsubscribe(); form.removeEventListener('submit', submit); root.replaceChildren(); };
}
