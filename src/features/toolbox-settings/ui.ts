import { FEATURES, type FeatureId } from '../catalog';
import { readSettings, subscribeSettings, writeSettings } from '../../platform/storage';
import type { Settings } from '../../shared/settings';

const featureHelp: Record<FeatureId, readonly string[]> = {
  'allow-paste': ['可在网页迷你工具栏或悬浮框中快速开关，再将文本粘贴到输入框或代码编辑器。'],
  'question-extract': ['打开网页悬浮框可提取题目、编辑预览，并逐题复制或复制全部题目。'],
  'ai-answer': ['学习通的答题面板可使用已配置的模型；思维阶梯简答题需手动发送。', '浙学练习可在答题面板选择 AI 生成参考答案。'],
  'question-answer': ['学习通章节测验支持与章节学习联动。', '浙学练习填写完成后，请核对答案并在练习页提交。'],
  'chapter-study': ['进入章节详情页后，可在“章节学习”工作区调整起点、倍速和静音，也可暂停或继续。'],
  'zjooc-study': ['进入课程详情页后，视频以平台最高倍速静音播放；遇到课件会点击“完成学习”，直至课程最后一节。'],
};

/** Global feature controls. The options entrypoint owns routing, never feature policy. */
export function mountToolboxSettings(root: HTMLElement): () => void {
  root.innerHTML = `<div class="card">
    <div class="section-heading"><h2>功能开关</h2><p>下方开关自动保存，并应用到已打开的学习页面。</p></div>
    <div class="master-row"><div><label class="control-title" for="master-switch">工具箱总开关</label><p id="master-detail">正在读取设置…</p>
    <p id="master-status" class="setting-status" role="status" aria-atomic="true" hidden></p>
    <button class="secondary retry-button" type="button" hidden>重新读取设置</button></div>
    <label class="switch"><input id="master-switch" type="checkbox" role="switch" aria-describedby="master-detail master-status" disabled /><span class="switch-track" aria-hidden="true"></span></label></div>
    <div class="feature-list"></div></div>`;
  const master = root.querySelector<HTMLInputElement>('#master-switch')!;
  const detail = root.querySelector<HTMLElement>('#master-detail')!;
  const list = root.querySelector<HTMLElement>('.feature-list')!;
  const masterStatus = root.querySelector<HTMLElement>('#master-status')!;
  const retry = root.querySelector<HTMLButtonElement>('.retry-button')!;
  const switches: Array<{ id: FeatureId; input: HTMLInputElement }> = [];
  let visibleStatus: HTMLElement | undefined;
  let settings: Settings | undefined;
  let saving = false;
  let loading = false;
  let events = 0;
  let disposed = false;

  function clearStatus(): void {
    if (visibleStatus) {
      visibleStatus.hidden = true;
      visibleStatus.textContent = '';
      visibleStatus = undefined;
    }
  }

  function tell(status: HTMLElement, message: string, kind: 'pending' | 'success' | 'error'): void {
    if (visibleStatus !== status) clearStatus();
    visibleStatus = status;
    status.dataset.kind = kind;
    status.hidden = false;
    status.textContent = message;
  }

  function render(): void {
    if (disposed) return;
    master.checked = settings?.enabled ?? false;
    master.disabled = !settings || loading || saving;
    detail.textContent = !settings ? (loading ? '正在读取设置…' : '控制两个网站上的工具箱。')
      : settings.enabled ? '已开启，按下方开关启用各项功能。' : '已暂停；各功能的开关状态会保留。';
    for (const { id, input } of switches) {
      input.checked = settings?.features[id] ?? false;
      input.disabled = !settings || loading || saving;
    }
    retry.disabled = loading || saving;
  }

  async function load(): Promise<void> {
    if (loading || saving || disposed) return;
    const start = events;
    loading = true;
    clearStatus();
    render();
    try {
      const loaded = await readSettings();
      if (disposed) return;
      if (events === start) settings = loaded;
      retry.hidden = true;
    } catch {
      if (!disposed && !settings) {
        retry.hidden = false;
        tell(masterStatus, '设置读取失败，请重新读取。', 'error');
      }
    } finally {
      loading = false;
      render();
    }
  }

  async function save(status: HTMLElement, update: (current: Settings) => Settings): Promise<void> {
    if (!settings || loading || saving || disposed) { render(); return; }
    const previous = settings;
    const start = events;
    settings = update(previous);
    saving = true;
    tell(status, '正在保存…', 'pending');
    render();
    try {
      await writeSettings(settings);
      if (!disposed) tell(status, '已保存。', 'success');
    } catch (error) {
      const restorePrevious = events === start;
      if (restorePrevious) settings = previous;
      const reason = error instanceof Error ? error.message.trim() : '';
      const failure = reason ? `保存失败。 ${reason}` : '保存失败，请重试。';
      const outcome = restorePrevious ? '已恢复更改前的状态。' : '当前显示最新同步的状态。';
      if (!disposed) tell(status, `${failure} ${outcome}`, 'error');
    } finally {
      saving = false;
      render();
    }
  }

  const scopes = { shared: '两站共用', chaoxing: '仅学习通', zjooc: '仅浙学' };
  for (const [scope, scopeLabel] of Object.entries(scopes)) {
    const group = document.createElement('section');
    group.dataset.platform = scope;
    const heading = document.createElement('div');
    heading.className = 'section-heading';
    const title = document.createElement('h3');
    title.className = 'control-title';
    title.id = `platform-${scope}`;
    title.textContent = scopeLabel;
    group.setAttribute('aria-labelledby', title.id);
    heading.append(title);
    group.append(heading);
    list.append(group);
    for (const feature of FEATURES) {
      // The AI preference also controls batch answers on Zjooc, while its standalone UI is Chaoxing-only.
      const shared = feature.id === 'ai-answer' || feature.supportedPlatforms.length > 1;
      if ((shared ? 'shared' : feature.supportedPlatforms[0]) !== scope) continue;
      const row = document.createElement('div');
      row.className = 'feature-row';
      const copy = document.createElement('div');
      copy.className = 'feature-copy';
      const label = document.createElement('label');
      label.className = 'control-title';
      label.htmlFor = `feature-${feature.id}`;
      label.textContent = feature.title;
      const description = document.createElement('span');
      description.className = 'feature-description';
      description.id = `description-${feature.id}`;
      switch (feature.id) {
        case 'ai-answer': description.textContent = '使用 API 设置中的模型为答题面板生成参考答案。'; break;
        case 'question-answer': description.textContent = '从言溪题库或 AI 获取参考答案并逐题填入。'; break;
        default: description.textContent = feature.description;
      }
      const help = document.createElement('details');
      help.className = 'feature-help';
      const summary = document.createElement('summary');
      const helpLabel = document.createElement('span');
      helpLabel.className = 'feature-help-label';
      helpLabel.textContent = '使用说明';
      summary.append(description, helpLabel);
      summary.setAttribute('aria-label', `${feature.title}：${description.textContent} 使用说明`);
      help.append(summary);
      for (const text of featureHelp[feature.id]) {
        const paragraph = document.createElement('p');
        paragraph.textContent = text;
        help.append(paragraph);
      }
      const status = document.createElement('p');
      status.id = `status-${feature.id}`;
      status.className = 'setting-status';
      status.setAttribute('role', 'status');
      status.setAttribute('aria-atomic', 'true');
      status.hidden = true;
      copy.append(label, help, status);
      const toggle = document.createElement('label');
      toggle.className = 'switch';
      const input = document.createElement('input');
      input.id = label.htmlFor;
      input.type = 'checkbox';
      input.disabled = true;
      input.setAttribute('role', 'switch');
      input.setAttribute('aria-describedby', `${description.id} ${status.id}`);
      const track = document.createElement('span');
      track.className = 'switch-track';
      track.setAttribute('aria-hidden', 'true');
      toggle.append(input, track);
      row.append(copy, toggle);
      group.append(row);
      switches.push({ id: feature.id, input });
      input.addEventListener('change', () => {
        const enabled = input.checked;
        void save(status, current => ({ ...current, features: { ...current.features, [feature.id]: enabled } }));
      });
    }
  }
  master.addEventListener('change', () => {
    const enabled = master.checked;
    void save(masterStatus, current => ({ ...current, enabled }));
  });
  retry.addEventListener('click', () => void load());
  const unsubscribe = subscribeSettings(updated => {
    events += 1;
    settings = updated;
    if (!retry.hidden) clearStatus();
    retry.hidden = true;
    render();
  });
  void load();
  return () => { disposed = true; unsubscribe(); };
}
