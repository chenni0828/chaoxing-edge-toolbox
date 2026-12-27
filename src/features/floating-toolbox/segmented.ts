export interface SegmentedTabDefinition<T extends string> {
  id: T;
  label: string;
  panel: HTMLElement;
}

export interface SegmentedControl<T extends string> {
  readonly element: HTMLElement;
  active(): T;
  select(id: T, focus?: boolean): void;
  setVisible(id: T, visible: boolean): void;
  setLabel(id: T, label: string): void;
  setCount(id: T, count: string): void;
  setDot(id: T, kind: '' | 'warning' | 'error' | 'active'): void;
  dispose(): void;
}

let nextGroupId = 0;

/** Shared segmented tab switcher for compact toolbox workspaces. */
export function createSegmentedControl<T extends string>(options: {
  ariaLabel: string;
  tabs: ReadonlyArray<SegmentedTabDefinition<T>>;
  initial?: T;
  onChange?(id: T): void;
}): SegmentedControl<T> {
  const groupId = `cx-seg-${++nextGroupId}`;
  const listeners = new AbortController();
  const { signal } = listeners;
  const list = document.createElement('div');
  list.className = 'cx-segmented';
  list.setAttribute('role', 'tablist');
  list.setAttribute('aria-label', options.ariaLabel);

  const items = new Map<T, {
    button: HTMLButtonElement;
    text: HTMLSpanElement;
    count: HTMLSpanElement;
    dot: HTMLSpanElement;
    panel: HTMLElement;
    visible: boolean;
  }>();
  const order: T[] = [];

  for (const tab of options.tabs) {
    order.push(tab.id);
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'cx-segmented-tab';
    button.id = `${groupId}-tab-${tab.id}`;
    button.setAttribute('role', 'tab');
    button.dataset.segTab = tab.id;
    const text = document.createElement('span');
    text.className = 'cx-tab-text';
    text.textContent = tab.label;
    const count = document.createElement('span');
    count.className = 'cx-tab-count';
    count.hidden = true;
    const dot = document.createElement('span');
    dot.className = 'cx-tab-dot';
    dot.setAttribute('aria-hidden', 'true');
    dot.hidden = true;
    button.append(text, count, dot);
    tab.panel.id = tab.panel.id || `${groupId}-panel-${tab.id}`;
    tab.panel.setAttribute('role', 'tabpanel');
    tab.panel.setAttribute('aria-labelledby', button.id);
    button.setAttribute('aria-controls', tab.panel.id);
    list.append(button);
    items.set(tab.id, { button, text, count, dot, panel: tab.panel, visible: true });
  }

  let current: T = options.initial && items.has(options.initial) ? options.initial : order[0];

  function visibleIds(): T[] {
    return order.filter(id => items.get(id)?.visible);
  }

  function sync(): void {
    const visible = visibleIds();
    if (!items.get(current)?.visible && visible.length) current = visible[0];
    list.hidden = visible.length <= 1;
    for (const id of order) {
      const item = items.get(id)!;
      const selected = item.visible && id === current;
      item.button.hidden = !item.visible;
      item.button.setAttribute('aria-selected', String(selected));
      item.button.tabIndex = selected ? 0 : -1;
      item.panel.hidden = !selected;
    }
  }

  function select(id: T, focus = false): void {
    const item = items.get(id);
    if (!item || !item.visible) return;
    const changed = current !== id;
    current = id;
    sync();
    if (focus) item.button.focus({ preventScroll: true });
    if (changed) options.onChange?.(current);
  }

  list.addEventListener('click', (event) => {
    if (!(event.target instanceof Element)) return;
    const target = event.target.closest<HTMLButtonElement>('[data-seg-tab]');
    const id = target?.dataset.segTab as T | undefined;
    if (id) select(id, false);
  }, { signal });

  list.addEventListener('keydown', (event) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    const visible = visibleIds();
    if (visible.length <= 1) return;
    event.preventDefault();
    const index = visible.indexOf(current);
    const next = event.key === 'Home' ? 0
      : event.key === 'End' ? visible.length - 1
        : (index + (event.key === 'ArrowRight' ? 1 : -1) + visible.length) % visible.length;
    select(visible[next], true);
  }, { signal });

  sync();

  return {
    element: list,
    active: () => current,
    select,
    setVisible(id, visible) {
      const item = items.get(id);
      if (!item || item.visible === visible) return;
      item.visible = visible;
      const previous = current;
      sync();
      if (previous !== current) options.onChange?.(current);
    },
    setLabel(id, label) {
      const item = items.get(id);
      if (item && item.text.textContent !== label) item.text.textContent = label;
    },
    setCount(id, count) {
      const item = items.get(id);
      if (!item) return;
      item.count.textContent = count;
      item.count.hidden = !count;
    },
    setDot(id, kind) {
      const item = items.get(id);
      if (!item) return;
      item.dot.hidden = !kind;
      if (kind) item.dot.dataset.kind = kind;
      else delete item.dot.dataset.kind;
    },
    dispose() {
      listeners.abort();
      list.remove();
    },
  };
}
