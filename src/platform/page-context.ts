import { isThinkLadderUrl } from '../features/ai-answer/adapters/think-ladder';
import { isChapterStudyUrl } from '../features/chapter-study/adapters/chapter';
import { hasZjoocQuestionPage, hasZjoocReviewPage, ZJOOC_QUESTION_PAGE_MARKERS } from '../features/question-answer/adapters/zjooc';
import { isPlatformUrl } from '../shared/sites';

export type PageContext = 'chapter' | 'homework' | 'exam' | 'think-ladder' | 'chaoxing-home' | 'zjooc-test' | 'zjooc-review' | 'generic';

const PAGE_MARKERS = '#coursetree, #fanyaMarking, #submitForm, #submitTest, #realApp, #chatScroll, #spaceLeftContainer, .questionLi, input[name="workAnswerId"], iframe';
const PAGE_IDS = new Set(['coursetree', 'fanyaMarking', 'submitForm', 'submitTest', 'realApp', 'chatScroll', 'spaceLeftContainer']);

function isEditorContent(element: Element): boolean {
  return Boolean(element.closest('.edui-editor-iframeholder'));
}

function containsPageMarker(node: Node): boolean {
  if (node.nodeType !== 1) return false;
  const element = node as Element;
  if (isEditorContent(element)) return false;
  return element.matches(PAGE_MARKERS) || Array.from(element.querySelectorAll(PAGE_MARKERS)).some((marker) => !isEditorContent(marker));
}

function changesPageStructure(record: MutationRecord): boolean {
  if (record.target.nodeType === 1 && isEditorContent(record.target as Element)) return false;
  if (record.type === 'childList') {
    return [...record.addedNodes, ...record.removedNodes].some(containsPageMarker);
  }
  if (record.target.nodeType !== 1) return false;
  const target = record.target as Element;
  if (isEditorContent(target)) return false;
  switch (record.attributeName) {
    case 'src': return target.tagName === 'IFRAME';
    case 'action': return target.matches('form#submitForm, form#submitTest');
    case 'id': return PAGE_IDS.has(target.id) || PAGE_IDS.has(record.oldValue ?? '');
    case 'class': return target.classList.contains('questionLi') !== (record.oldValue ?? '').split(/\s+/).includes('questionLi');
    case 'name': return target.tagName === 'INPUT' && (target.getAttribute('name') === 'workAnswerId' || record.oldValue === 'workAnswerId');
    default: return false;
  }
}

function containsZjoocPageMarker(node: Node): boolean {
  if (node.nodeType !== 1) return false;
  const element = node as Element;
  return element.matches(ZJOOC_QUESTION_PAGE_MARKERS) || Boolean(element.querySelector(ZJOOC_QUESTION_PAGE_MARKERS));
}

function changesZjoocPageStructure(record: MutationRecord): boolean {
  if (record.type === 'childList') {
    return [...record.addedNodes, ...record.removedNodes].some(containsZjoocPageMarker)
      || (record.target.nodeType === 1 && (record.target as Element).matches(ZJOOC_QUESTION_PAGE_MARKERS));
  }
  return containsZjoocPageMarker(record.target);
}

export function isHomeworkUrl(value: string): boolean {
  if (!isPlatformUrl(value, 'chaoxing')) return false;
  try {
    return /^\/(?:mooc-ans\/)?(?:mooc2\/)?work(?:\/|$)/i.test(new URL(value).pathname);
  } catch { return false; }
}

export function isExamUrl(value: string): boolean {
  if (!isPlatformUrl(value, 'chaoxing')) return false;
  try { return /^\/(?:(?:mooc|exam)-ans\/)?(?:mooc2\/)?exam(?:\/|$)/i.test(new URL(value).pathname); }
  catch { return false; }
}

export function isChaoxingHomeUrl(value: string): boolean {
  if (!isPlatformUrl(value, 'chaoxing')) return false;
  try {
    const url = new URL(value);
    if (!/^(?:i|v\d+)\.chaoxing\.com$/i.test(url.hostname)) return false;
    return /^\/(?:$|base(?:\/(?:index(?:New)?)?)?$|space(?:\/|$))/i.test(url.pathname);
  } catch { return false; }
}

function isChaoxingHomeDocument(doc: Document): boolean {
  return Boolean(doc.querySelector('#spaceLeftContainer') && doc.querySelector('iframe#frame_content'))
    || Boolean(doc.body?.className && /\bspace-v\d+\b/.test(doc.body.className) && doc.querySelector('.menu-list-ul'));
}

export function pageContextFromUrl(value: string): PageContext {
  if (isChapterStudyUrl(value)) return 'chapter';
  if (isThinkLadderUrl(value)) return 'think-ladder';
  if (isExamUrl(value)) return 'exam';
  if (isHomeworkUrl(value)) return 'homework';
  if (isChaoxingHomeUrl(value)) return 'chaoxing-home';
  return 'generic';
}

/** Known work routes and work-specific markup, including accessible embedded pages. */
export function readPageContext(doc: Document): PageContext {
  if (isPlatformUrl(doc.location?.href ?? doc.URL, 'zjooc')) {
    if (hasZjoocQuestionPage(doc)) return 'zjooc-test';
    return hasZjoocReviewPage(doc) ? 'zjooc-review' : 'generic';
  }
  const visited = new Set<Document>();
  function inspect(current: Document, depth: number): PageContext {
    if (visited.has(current) || depth > 3) return 'generic';
    visited.add(current);
    const href = current.location?.href ?? current.URL;
    const route = pageContextFromUrl(href);
    if (route !== 'generic' && route !== 'chaoxing-home') return route;
    // The chapter shell owns embedded work routes, including its chapter quiz.
    if (current.querySelector('#coursetree') && current.querySelector('iframe#iframe')) return 'chapter';
    const workForm = current.querySelector<HTMLFormElement>('form#submitForm, form#submitTest');
    if (workForm && isExamUrl(workForm.action)) return 'exam';
    if (current.querySelector('#fanyaMarking .questionLi, #submitForm input[name="workAnswerId"]')) return 'homework';
    if (workForm && isHomeworkUrl(workForm.action)) return 'homework';
    for (const frame of current.querySelectorAll<HTMLIFrameElement>('iframe')) {
      if (isEditorContent(frame)) continue;
      const src = frame.getAttribute('src');
      if (src) {
        try {
          const url = new URL(src, current.baseURI).href;
          const frameRoute = pageContextFromUrl(url);
          if (frameRoute !== 'generic' && frameRoute !== 'chaoxing-home') return frameRoute;
        } catch { /* An unloaded or malformed frame is not a page classification. */ }
      }
      try {
        if (frame.contentDocument) {
          const context = inspect(frame.contentDocument, depth + 1);
          if (context !== 'generic' && context !== 'chaoxing-home') return context;
        }
      } catch { /* Cross-origin frames are classified by known src routes only. */ }
    }
    if (depth === 0 && (route === 'chaoxing-home' || isChaoxingHomeDocument(current))) return 'chaoxing-home';
    return 'generic';
  }
  return inspect(doc, 0);
}

export function pageToolsTitle(context: PageContext): string {
  return context === 'chapter' ? '章节学习' : context === 'exam' ? '考试' : context === 'homework' ? '作业'
    : context === 'think-ladder' ? '思维阶梯' : context === 'chaoxing-home' ? '学习通首页'
      : context === 'zjooc-test' ? '阶段测试' : context === 'zjooc-review' ? '批阅题库' : '页面工具';
}

/** Reclassify late page/frame content; callers decide whether navigation may change. */
export function observePageContext(doc: Document, changed: (context: PageContext) => void): () => void {
  const zjooc = isPlatformUrl(doc.location?.href ?? doc.URL, 'zjooc');
  const observers = new Map<Document, MutationObserver>();
  let context = readPageContext(doc);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  const schedule = () => {
    if (disposed || timer !== undefined) return;
    timer = setTimeout(() => {
      timer = undefined;
      watchDocuments();
      const next = readPageContext(doc);
      if (next !== context) { context = next; changed(next); }
    }, 120);
  };
  const onLoad = (event: Event) => {
    const target = event.target as Node | null;
    if (target?.nodeType === 1 && (target as Element).tagName === 'IFRAME' && !isEditorContent(target as Element)) schedule();
  };
  function watchDocuments(): void {
    const currentDocuments = new Set<Document>();
    function visit(current: Document, depth: number): void {
      if (depth > 3 || currentDocuments.has(current)) return;
      currentDocuments.add(current);
      if (!observers.has(current)) {
        const observer = new MutationObserver(records => { if (records.some(zjooc ? changesZjoocPageStructure : changesPageStructure)) schedule(); });
        observer.observe(current, { childList: true, subtree: true, attributes: true, attributeOldValue: !zjooc,
          attributeFilter: zjooc ? ['class', 'style', 'hidden', 'aria-hidden'] : ['src', 'action', 'class', 'id', 'name'] });
        observers.set(current, observer);
        if (!zjooc) current.addEventListener('load', onLoad, true);
      }
      if (zjooc) return;
      for (const frame of current.querySelectorAll('iframe')) {
        if (isEditorContent(frame)) continue;
        try { if (frame.contentDocument) visit(frame.contentDocument, depth + 1); }
        catch { /* Cross-origin frame changes are observed through src and load. */ }
      }
    }
    visit(doc, 0);
    for (const [current, observer] of observers) {
      if (currentDocuments.has(current)) continue;
      observer.disconnect();
      current.removeEventListener('load', onLoad, true);
      observers.delete(current);
    }
  }
  watchDocuments();
  return () => {
    disposed = true;
    if (timer !== undefined) clearTimeout(timer);
    for (const [current, observer] of observers) {
      observer.disconnect();
      current.removeEventListener('load', onLoad, true);
    }
    observers.clear();
  };
}
