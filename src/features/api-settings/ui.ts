import { clearApiConfig, fetchApiModels, getApiStatus, readApiConfig, saveApiConfig, testApiConnection } from './client';
import { apiOrigin, emptyApiConfig, normalizeApiConfig, normalizeApiEndpoint, validateApiConfig, validateApiCredentials, type ApiConfig, type ApiCredentials } from './types';

/** API secrets are editable only in the trusted extension settings page. */
export function mountApiSettings(root: HTMLElement): () => void {
  root.innerHTML = `<div class="card">
    <div class="section-heading"><h2>API 设置</h2><p>连接兼容 Chat Completions 协议的模型服务。</p></div>
    <form class="settings-form api-settings-form" autocomplete="off">
      <p class="inline-note">学习通和浙学共用模型配置。批量答题按题目独立请求，只发送正在处理的题目。浙学练习填入后需在页面手动提交。</p>
      <div class="field"><label for="api-endpoint">API 地址</label><input id="api-endpoint" name="endpoint" type="url" inputmode="url" placeholder="https://服务商域名/v1" spellcheck="false" autocapitalize="none" aria-describedby="endpoint-help endpoint-preview endpoint-error" maxlength="2048" required disabled /><p id="endpoint-help" class="field-help">支持基础或完整地址，自动补全 <code>/chat/completions</code>。</p><p id="endpoint-preview" class="field-help endpoint-preview" hidden></p><p id="endpoint-error" class="field-error" aria-live="polite" hidden></p></div>
      <div class="field"><label for="api-key">API Key</label><div class="input-action"><input id="api-key" name="api-key" type="password" spellcheck="false" autocapitalize="none" autocomplete="off" aria-describedby="key-help" maxlength="4096" required disabled /><button class="secondary reveal-key" type="button" aria-controls="api-key" aria-pressed="false" disabled>显示</button></div><p id="key-help" class="field-help">密钥仅保存在本机，学习平台网页无法读取。</p></div>
      <div class="field"><label for="api-model">模型名称</label><div class="input-action"><input id="api-model" name="model" type="text" placeholder="填写或自动获取服务商的模型 ID" spellcheck="false" autocapitalize="none" aria-describedby="model-help model-status" maxlength="200" required disabled /><button class="secondary fetch-models" type="button" aria-controls="api-model-picker" disabled>获取模型</button></div><p id="model-help" class="field-help">可手动填写服务商提供的模型 ID，或填好地址与 Key 后点击“获取模型”。</p><div class="model-status-row" hidden><p id="model-status" class="model-status" role="status" aria-live="polite"></p><button class="text-button toggle-model-picker" type="button" aria-controls="api-model-picker" aria-expanded="false" hidden>展开列表</button></div><div id="api-model-picker" class="model-picker" hidden><div class="model-picker-bar"><input class="model-filter" type="search" placeholder="筛选模型名称…" spellcheck="false" autocapitalize="none" aria-label="筛选已获取的模型" hidden /><div class="model-picker-meta"><span class="model-picker-count" aria-live="polite"></span><button class="text-button model-picker-close" type="button">收起</button></div></div><div class="model-options" role="listbox" aria-label="可用模型列表"></div></div></div>
      <details class="advanced-settings"><summary>高级选项与数据说明</summary><label class="checkbox-row" for="api-stream"><input id="api-stream" type="checkbox" checked disabled /><span>使用流式响应</span></label><p class="field-help">默认开启；完整生成并校验后，一次填入回答。</p><label class="checkbox-row" for="api-images"><input id="api-images" type="checkbox" disabled /><span>此模型支持图片输入</span></label><p class="field-help">仅在服务商确认模型支持 image_url 图片输入时开启。图片题会随题目发送；未开启时不使用 AI 猜测图片内容。</p><p class="field-help">地址末尾误带的标点会自动移除，完整端点不会重复补全。保存时仅申请所填域名权限。</p></details>
      <div class="api-actions">
        <p id="api-saved-status" class="saved-status" aria-live="polite">正在读取 API 设置…</p>
        <div class="button-row"><button class="primary save-api" type="submit" disabled>保存配置</button><button class="secondary test-api" type="button" aria-describedby="api-saved-status api-test-help" disabled>测试连接</button><button class="text-button clear-api" type="button" disabled>清除配置</button></div>
        <p id="api-test-help" class="field-help">保存不调用模型；测试会发送一次简短请求。</p>
        <div class="feedback" role="status" aria-live="polite" aria-atomic="true" hidden></div>
        <button class="secondary retry-button" type="button" hidden>重新读取设置</button>
      </div>
    </form></div>`;
  const form = root.querySelector<HTMLFormElement>('form')!;
  const endpoint = root.querySelector<HTMLInputElement>('#api-endpoint')!;
  const endpointPreview = root.querySelector<HTMLElement>('#endpoint-preview')!;
  const endpointError = root.querySelector<HTMLElement>('#endpoint-error')!;
  const key = root.querySelector<HTMLInputElement>('#api-key')!;
  const model = root.querySelector<HTMLInputElement>('#api-model')!;
  const fetchModelsBtn = root.querySelector<HTMLButtonElement>('.fetch-models')!;
  const modelStatusRow = root.querySelector<HTMLElement>('.model-status-row')!;
  const modelStatus = root.querySelector<HTMLElement>('#model-status')!;
  const toggleModelPicker = root.querySelector<HTMLButtonElement>('.toggle-model-picker')!;
  const modelPicker = root.querySelector<HTMLElement>('#api-model-picker')!;
  const modelFilter = root.querySelector<HTMLInputElement>('.model-filter')!;
  const modelCount = root.querySelector<HTMLElement>('.model-picker-count')!;
  const modelClose = root.querySelector<HTMLButtonElement>('.model-picker-close')!;
  const modelOptions = root.querySelector<HTMLElement>('.model-options')!;
  const stream = root.querySelector<HTMLInputElement>('#api-stream')!;
  const images = root.querySelector<HTMLInputElement>('#api-images')!;
  const save = root.querySelector<HTMLButtonElement>('.save-api')!;
  const test = root.querySelector<HTMLButtonElement>('.test-api')!;
  const clear = root.querySelector<HTMLButtonElement>('.clear-api')!;
  const reveal = root.querySelector<HTMLButtonElement>('.reveal-key')!;
  const status = root.querySelector<HTMLElement>('.saved-status')!;
  const feedback = root.querySelector<HTMLElement>('.feedback')!;
  const retry = root.querySelector<HTMLButtonElement>('.retry-button')!;
  let saved = emptyApiConfig();
  let loaded = false;
  let busy: 'load' | 'save' | 'test' | 'clear' | 'models' | undefined;
  let authorized = false;
  let disposed = false;
  let fetchedModels: string[] = [];
  let fetchedFor: ApiCredentials | undefined;
  let pickerOpen = false;
  let modelMessage = '';
  let modelMessageKind: 'info' | 'success' | 'error' = 'info';

  function renderModelPicker(): void {
    if (disposed) return;
    modelStatus.textContent = modelMessage;
    modelStatus.dataset.kind = modelMessageKind;
    modelStatus.hidden = !modelMessage;
    const canReopen = fetchedModels.length > 0 && !pickerOpen;
    toggleModelPicker.hidden = !canReopen;
    toggleModelPicker.disabled = !loaded || Boolean(busy);
    toggleModelPicker.setAttribute('aria-expanded', String(pickerOpen && fetchedModels.length > 0));
    modelStatusRow.hidden = modelStatus.hidden && toggleModelPicker.hidden;

    if (!pickerOpen || fetchedModels.length === 0) {
      modelPicker.hidden = true;
      modelOptions.replaceChildren();
      return;
    }

    modelPicker.hidden = false;
    modelFilter.hidden = fetchedModels.length <= 6;
    modelFilter.disabled = !loaded || Boolean(busy);
    modelClose.disabled = !loaded || Boolean(busy);
    const terms = modelFilter.hidden ? [] : modelFilter.value.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const filtered = terms.length === 0
      ? fetchedModels
      : fetchedModels.filter((id) => {
          const lower = id.toLowerCase();
          return terms.every((term) => lower.includes(term));
        });
    modelCount.textContent = filtered.length === fetchedModels.length
      ? `已获取 ${fetchedModels.length} 个模型`
      : `匹配 ${filtered.length} / ${fetchedModels.length}`;

    if (filtered.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'model-empty';
      empty.textContent = '未找到匹配的模型，可直接手动输入模型名称。';
      modelOptions.replaceChildren(empty);
      return;
    }

    const currentModel = model.value.trim();
    const buttons = filtered.map((id) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'model-option';
      button.setAttribute('role', 'option');
      button.setAttribute('aria-selected', String(id === currentModel));
      button.dataset.model = id;
      button.textContent = id;
      button.disabled = !loaded || Boolean(busy);
      return button;
    });
    modelOptions.replaceChildren(...buttons);
  }

  function setModelStatus(message = '', kind: 'info' | 'success' | 'error' = 'info'): void {
    modelMessage = message;
    modelMessageKind = kind;
    renderModelPicker();
  }

  function clearFetchedModels(clearStatus = true): void {
    fetchedModels = [];
    fetchedFor = undefined;
    pickerOpen = false;
    modelFilter.value = '';
    if (clearStatus) {
      modelMessage = '';
      modelMessageKind = 'info';
    }
    renderModelPicker();
  }

  function showEndpointError(message = ''): void {
    endpointError.textContent = message;
    endpointError.hidden = !message;
    if (message) endpoint.setAttribute('aria-invalid', 'true');
    else endpoint.removeAttribute('aria-invalid');
  }

  function inspectEndpoint(reportError = false): boolean {
    const normalized = normalizeApiEndpoint(endpoint.value);
    endpointPreview.hidden = true;
    if (!normalized) {
      showEndpointError(reportError ? '请填写服务商的 API 基础地址或完整地址。' : '');
      return false;
    }
    try {
      apiOrigin(normalized);
      endpointPreview.textContent = `实际请求地址：${normalized}`;
      endpointPreview.hidden = false;
      showEndpointError();
      return true;
    } catch (error) {
      if (reportError) showEndpointError(errorText(error, 'API 地址格式不正确。'));
      return false;
    }
  }

  function values(): ApiConfig {
    return normalizeApiConfig({ version: 1, endpoint: endpoint.value, apiKey: key.value, model: model.value, stream: stream.checked, supportsImages: images.checked });
  }

  function dirty(): boolean {
    const current = values();
    return current.endpoint !== saved.endpoint || current.apiKey !== saved.apiKey || current.model !== saved.model || current.stream !== saved.stream || current.supportsImages !== saved.supportsImages;
  }

  function populated(): boolean { return Boolean(saved.endpoint && saved.apiKey && saved.model); }

  function tell(message: string, error = false): void {
    if (disposed) return;
    feedback.textContent = message;
    feedback.dataset.kind = error ? 'error' : 'success';
    feedback.hidden = false;
  }

  function errorText(error: unknown, fallback: string): string {
    if (!(error instanceof Error) || !error.message) return fallback;
    let text = error.message;
    for (const secret of [key.value.trim(), saved.apiKey]) if (secret) text = text.split(secret).join('***');
    return text.length <= 500 ? text : fallback;
  }

  function render(): void {
    if (disposed) return;
    inspectEndpoint();
    for (const input of [endpoint, key, model, stream, images]) input.disabled = !loaded || Boolean(busy);
    fetchModelsBtn.disabled = !loaded || Boolean(busy);
    save.disabled = !loaded || Boolean(busy);
    test.disabled = !loaded || Boolean(busy) || !populated() || !authorized || dirty();
    clear.disabled = !loaded || Boolean(busy) || !populated();
    reveal.disabled = !loaded || Boolean(busy);
    retry.disabled = Boolean(busy);
    fetchModelsBtn.textContent = busy === 'models' ? '获取中…' : '获取模型';
    save.textContent = busy === 'save' ? '正在保存…' : '保存配置';
    test.textContent = busy === 'test' ? '正在连接…' : '测试连接';
    clear.textContent = busy === 'clear' ? '正在清除…' : '清除配置';
    renderModelPicker();
    form.setAttribute('aria-busy', String(Boolean(busy)));
    if (busy === 'load') status.textContent = '正在读取 API 设置…';
    else if (!loaded) status.textContent = '设置尚未读取，请重试。';
    else if (dirty()) status.textContent = '配置已更改，请保存后重新测试。';
    else if (!populated()) status.textContent = '尚未配置 API，请填写并保存。';
    else status.textContent = authorized ? '配置已保存在本机。' : '域名尚未授权，请重新保存以授权。';
  }

  function apply(config: ApiConfig): void {
    endpoint.value = config.endpoint;
    key.value = config.apiKey;
    model.value = config.model;
    stream.checked = config.stream;
    images.checked = config.supportsImages === true;
    key.type = 'password';
    reveal.textContent = '显示';
    reveal.setAttribute('aria-pressed', 'false');
    showEndpointError();
  }

  async function load(): Promise<void> {
    if (busy || disposed) return;
    busy = 'load';
    render();
    try {
      const [config, apiStatus] = await Promise.all([readApiConfig(), getApiStatus()]);
      if (disposed) return;
      saved = config;
      authorized = apiStatus.authorized;
      loaded = true;
      apply(config);
      feedback.hidden = true;
      retry.hidden = true;
    } catch {
      retry.hidden = false;
      tell('API 设置读取失败，请重新读取；已有配置未被修改。', true);
    } finally { busy = undefined; render(); }
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!loaded || busy || disposed) return;
    if (!inspectEndpoint(true)) { endpoint.focus(); return; }
    const config = values();
    let grant: Promise<boolean>;
    try {
      validateApiConfig(config);
      // Request directly in the user gesture, before any asynchronous work.
      grant = chrome.permissions.request({ origins: [apiOrigin(config.endpoint)] });
    } catch (error) {
      tell(errorText(error, '接口配置无效，请检查填写内容。'), true);
      return;
    }
    busy = 'save';
    render();
    void (async () => {
      try {
        if (!await grant) { tell('未授予接口域名访问权限，配置未保存；原配置仍然保留。', true); return; }
        if (disposed) return;
        await saveApiConfig(config);
        if (disposed) return;
        saved = config;
        authorized = true;
        pickerOpen = false;
        modelMessage = '';
        modelMessageKind = 'info';
        apply(config);
        tell('配置已保存，可测试连接。');
      } catch (error) { tell(errorText(error, '保存失败，原配置仍然保留，请重试。'), true); }
      finally { busy = undefined; render(); }
    })();
  });

  test.addEventListener('click', () => {
    if (test.disabled || disposed) return;
    busy = 'test';
    render();
    tell('正在测试连接…');
    void (async () => {
      try {
        const result = await testApiConnection();
        tell(`${result.message}（${Math.round(result.latencyMs)} ms）`);
      } catch (error) { tell(errorText(error, '连接失败，请检查接口地址、密钥与模型名称。'), true); }
      finally { busy = undefined; render(); }
    })();
  });

  clear.addEventListener('click', () => {
    if (clear.disabled || disposed) return;
    busy = 'clear';
    render();
    void (async () => {
      try {
        await clearApiConfig();
        saved = emptyApiConfig();
        authorized = false;
        clearFetchedModels(true);
        apply(saved);
        tell('API 配置已清除。功能开关与悬浮框偏好已保留。');
      } catch { tell('清除失败，原配置仍然保留。', true); }
      finally { busy = undefined; render(); }
    })();
  });
  fetchModelsBtn.addEventListener('click', () => {
    if (!loaded || busy || disposed) return;
    if (!inspectEndpoint(true)) { endpoint.focus(); return; }
    const normalizedEndpoint = normalizeApiEndpoint(endpoint.value);
    const apiKey = key.value.trim();
    let grant: Promise<boolean>;
    try {
      validateApiCredentials({ endpoint: normalizedEndpoint, apiKey });
      // Request directly in the user gesture, before any asynchronous work.
      grant = chrome.permissions.request({ origins: [apiOrigin(normalizedEndpoint)] });
    } catch (error) {
      setModelStatus(errorText(error, '请先填写有效的接口地址和 API Key。'), 'error');
      if (!apiKey) key.focus();
      else endpoint.focus();
      return;
    }
    busy = 'models';
    feedback.hidden = true;
    setModelStatus('正在获取可用模型列表…', 'info');
    render();
    void (async () => {
      try {
        if (!await grant) {
          setModelStatus('未授予接口域名访问权限，无法获取模型列表。', 'error');
          return;
        }
        if (disposed) return;
        if (saved.endpoint && apiOrigin(saved.endpoint) === apiOrigin(normalizedEndpoint)) authorized = true;
        const result = await fetchApiModels({ endpoint: normalizedEndpoint, apiKey });
        if (disposed) return;
        endpoint.value = normalizedEndpoint;
        fetchedModels = result.models;
        fetchedFor = { endpoint: normalizedEndpoint, apiKey };
        modelFilter.value = '';
        if (result.models.length === 1 && !model.value.trim()) {
          model.value = result.models[0];
          pickerOpen = false;
          setModelStatus(`已获取并填入唯一可用模型：${result.models[0]}。`, 'success');
        } else {
          pickerOpen = true;
          setModelStatus(`已获取 ${result.models.length} 个模型，请点选或手动修改。`, 'success');
        }
      } catch (error) {
        setModelStatus(errorText(error, '获取模型列表失败，请检查接口地址与 API Key，或手动填写模型名称。'), 'error');
      } finally {
        busy = undefined;
        render();
      }
    })();
  });
  modelOptions.addEventListener('click', (event) => {
    const target = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('button.model-option') : null;
    if (!target || target.disabled || !target.dataset.model || disposed) return;
    const selected = target.dataset.model;
    model.value = selected;
    feedback.hidden = true;
    feedback.textContent = '';
    setModelStatus(`已选择模型：${selected}，记得保存配置。`, 'success');
    render();
    model.focus();
  });
  modelFilter.addEventListener('input', (event) => {
    event.stopPropagation();
    renderModelPicker();
  });
  modelFilter.addEventListener('keydown', (event) => {
    if (event.key === 'Enter') event.preventDefault();
  });
  modelClose.addEventListener('click', () => {
    pickerOpen = false;
    renderModelPicker();
  });
  toggleModelPicker.addEventListener('click', () => {
    if (!loaded || busy || !fetchedModels.length) return;
    pickerOpen = true;
    renderModelPicker();
    if (!modelFilter.hidden) modelFilter.focus();
  });
  reveal.addEventListener('click', () => {
    const visible = key.type === 'password';
    key.type = visible ? 'text' : 'password';
    reveal.textContent = visible ? '隐藏' : '显示';
    reveal.setAttribute('aria-pressed', String(visible));
  });
  endpoint.addEventListener('blur', () => {
    if (!endpoint.value || !inspectEndpoint(true)) return;
    endpoint.value = normalizeApiEndpoint(endpoint.value);
    render();
  });
  form.addEventListener('input', (event) => {
    if (event.target === modelFilter) return;
    if (event.target === endpoint) showEndpointError();
    if (event.target === endpoint || event.target === key) {
      if (fetchedFor && (normalizeApiEndpoint(endpoint.value) !== fetchedFor.endpoint || key.value.trim() !== fetchedFor.apiKey)) {
        clearFetchedModels(true);
      } else if (modelMessageKind === 'error') {
        modelMessage = '';
        modelMessageKind = 'info';
      }
    } else if (event.target === model && modelMessageKind === 'error') {
      modelMessage = '';
      modelMessageKind = 'info';
    }
    feedback.hidden = true;
    feedback.textContent = '';
    render();
  });
  retry.addEventListener('click', () => void load());
  void load();
  return () => { disposed = true; clearFetchedModels(true); key.value = ''; saved = emptyApiConfig(); };
}
