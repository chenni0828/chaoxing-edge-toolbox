import type { StudyFrameSnapshot, StudyTask, StudyTaskType, StudyUnsupportedJob } from './types';
import { readStudyCardLocation } from './adapters/chapter';
import { findPdfReaderFrame, isPdfCoursewareWindow } from './pdf-reader';
import { visible } from '../question-answer/adapters/shared';

export interface StudyPageWindow extends Window {
  attachments?: unknown;
  mArg?: { attachments?: unknown };
  finishJob?: () => void;
  swiperNext?: () => void;
  require?: (modules: string[], callback: (reader: unknown) => void) => void;
  readweb?: { goto?: (page: unknown) => void };
  epage?: unknown;
}

type Metadata = Record<string, unknown>;
interface Attachment { job?: unknown; isPassed?: unknown; jobid?: unknown; type?: unknown; property?: Metadata }
export interface DiscoveredStudyTask { task: StudyTask; owner: StudyPageWindow; element?: Element }
export interface StudyDiscovery extends StudyFrameSnapshot { entries: DiscoveredStudyTask[] }

const UNSUPPORTED_ATTACHMENT_REASONS: Record<string, string> = {
  live: '直播任务',
  insertlive: '直播任务',
  bbs: '讨论任务',
  insertbbs: '讨论任务',
  insertread: '专题阅读任务',
  vote: '投票任务',
  insertvote: '投票任务',
  questionnaire: '问卷任务',
  insertquestionnaire: '问卷任务',
  microcourse: '微课任务',
  insertmicrocourse: '微课任务',
};

function unsupportedReasonOf(typeValue: unknown, moduleValue: unknown): string | undefined {
  for (const raw of [moduleValue, typeValue]) {
    if (typeof raw !== 'string') continue;
    const key = raw.trim().toLowerCase();
    if (key && key in UNSUPPORTED_ATTACHMENT_REASONS) return UNSUPPORTED_ATTACHMENT_REASONS[key];
  }
  return undefined;
}

function unsupportedTitleOf(property: Metadata | undefined, fallback: string): string {
  const title = property?.name ?? property?.title ?? property?.bookname;
  return typeof title === 'string' && title.trim() ? title.trim().slice(0, 300) : fallback;
}

function record(value: unknown): Metadata | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Metadata : undefined;
}

function textId(value: unknown): string {
  return (typeof value === 'string' || typeof value === 'number') && String(value).length <= 100 ? String(value) : '';
}

function truth(value: unknown): boolean { return value === true || value === 1 || value === '1' || value === 'true'; }

function readData(element: Element | null): Metadata | undefined {
  if (!element) return undefined;
  const value = element.getAttribute('data');
  if (!value || value.length > 50000) return undefined;
  try { return record(JSON.parse(value)); } catch { return undefined; }
}

function attachmentList(win: StudyPageWindow): Attachment[] | undefined {
  try {
    const value = Array.isArray(win.attachments) ? win.attachments : win.mArg?.attachments;
    return Array.isArray(value) && value.every(item => Boolean(record(item))) ? value as Attachment[] : undefined;
  } catch { return undefined; }
}

function attachmentId(item: Attachment): string {
  return textId(item.jobid) || textId(item.property?._jobid);
}

function frameJobId(frame: Element): string {
  const data = readData(frame);
  const direct = textId(frame.getAttribute('jobid')) || textId(data?.jobid) || textId(data?._jobid);
  if (direct) return direct;
  try {
    const src = frame.getAttribute('src');
    if (src) {
      const params = new URL(src, frame.ownerDocument?.baseURI).searchParams;
      return textId(params.get('jobid')) || textId(params.get('_jobid')) || textId(params.get('jobId'));
    }
  } catch { /* Ignore malformed iframe src URLs. */ }
  return '';
}

function ancestry(win: StudyPageWindow): StudyPageWindow[] {
  const windows: StudyPageWindow[] = [win];
  let current = win;
  for (let depth = 0; depth < 8; depth += 1) {
    try {
      if (current.parent === current) break;
      const parent = current.parent as StudyPageWindow;
      void parent.document;
      windows.push(parent);
      current = parent;
    } catch { break; }
  }
  return windows;
}

function metadata(win: StudyPageWindow, element?: Element): Metadata[] {
  const values: Metadata[] = [];
  if (element) {
    const direct = readData(element);
    if (direct) values.push(direct);
  }
  for (const owner of ancestry(win)) {
    try {
      const value = readData(owner.frameElement);
      if (value) values.push(value);
    } catch { /* Cross-origin parents cannot supply trusted attachment metadata. */ }
  }
  return values;
}

function localJobId(win: StudyPageWindow): string {
  try {
    const params = new URL(win.location.href).searchParams;
    return textId(params.get('jobid')) || textId(params.get('_jobid'));
  } catch { return ''; }
}

export function isStudyTaskPassed({ task, owner, element }: DiscoveredStudyTask): boolean {
  const jobId = task.jobId;
  if (!jobId) return false;
  const matchesJob = (item: Metadata) => (textId(item.jobid) || textId(item._jobid)) === jobId;
  if (metadata(owner, element).some(item => matchesJob(item) && truth(item.isPassed))) return true;
  for (const win of ancestry(owner)) {
    if (attachmentList(win)?.some(item => attachmentId(item) === jobId && truth(item.isPassed))) return true;
    try {
      const frame = win.frameElement;
      if (!frame?.isConnected || !frame.parentElement?.classList.contains('ans-job-finished')) continue;
      if (frameJobId(frame) === jobId) return true;
    } catch { /* A cross-origin parent cannot confirm completion locally. */ }
  }
  return false;
}

function titleFor(property: Metadata | undefined, type: StudyTaskType): string {
  const fallback: Record<StudyTaskType, string> = {
    video: '音视频', courseware: '课件 / 书籍', 'audio-ppt': '带音频 PPT', book: '长时阅读',
    hyperlink: '链接阅读', 'chapter-test': '章节测验',
  };
  const title = property?.name ?? property?.title ?? property?.bookname;
  return typeof title === 'string' && title.trim() ? title.trim().slice(0, 300) : fallback[type];
}

function taskJobId(win: StudyPageWindow, data: Metadata[], element?: Element): string {
  const metadataId = data.map(item => textId(item.jobid) || textId(item._jobid)).find(Boolean);
  if (metadataId) return metadataId;
  if (element?.tagName === 'IFRAME') {
    const elementId = frameJobId(element);
    if (elementId) return elementId;
  }
  try {
    if (win.frameElement) return frameJobId(win.frameElement) || localJobId(win);
  } catch { /* The URL can still identify a cross-origin child task. */ }
  return localJobId(win);
}

function matchTask(win: StudyPageWindow, type: StudyTaskType, element?: Element): StudyTask | undefined {
  const data = metadata(win, element);
  const jobId = taskJobId(win, data, element);
  const lists = ancestry(win).flatMap(owner => attachmentList(owner) ?? []);
  const attachment = jobId ? lists.find(item => attachmentId(item) === jobId) : undefined;
  if (attachment) {
    if (truth(attachment.isPassed) || !truth(attachment.job)) {
      if (type !== 'chapter-test') return undefined;
    }
    if (type === 'chapter-test' && truth(attachment.isPassed)) return undefined;
    return { key: `${jobId}:${type}`, type, title: titleFor(attachment.property, type), jobId,
      isTaskPoint: truth(attachment.job) };
  }
  // A URL alone does not establish that an uncompleted task point exists.
  const explicit = data.find(item => textId(item.jobid ?? item._jobid) === jobId
    && (truth(item.job) || truth(item.isJob) || truth(item.isTaskPoint)) && !truth(item.isPassed));
  if (jobId && explicit) return { key: `${jobId}:${type}`, type, title: titleFor(explicit, type), jobId, isTaskPoint: true };
  if (type === 'chapter-test') return { key: `${jobId || 'chapter-test'}:${type}`, type,
    title: titleFor(undefined, type), jobId, isTaskPoint: false };
  if (jobId && !data.some(item => textId(item.jobid ?? item._jobid) === jobId && truth(item.isPassed))) {
    return { key: `${jobId}:${type}`, type, title: titleFor(data[0], type), jobId, isTaskPoint: false };
  }
  return undefined;
}

function parentOwnsReader(win: StudyPageWindow): boolean {
  try {
    const frame = win.frameElement;
    return Boolean(frame?.matches('iframe[name="bookifame"][src*="timing"]')
      && (win.parent as StudyPageWindow).document.querySelector('iframe[name="bookifame"][src*="timing"]') === frame);
  } catch { return false; }
}

function snapshotScope(win: StudyPageWindow): Pick<StudyFrameSnapshot, 'chapterId' | 'cardIndex'> {
  for (const owner of ancestry(win)) {
    const card = readStudyCardLocation(owner.location.href);
    if (card) return card;
  }
  const local = new URL(win.location.href).searchParams;
  const chapterId = local.get('knowledgeid') ?? local.get('knowledgeId')
    ?? win.document.querySelector<HTMLInputElement>('#curChapterId')?.value;
  return chapterId && /^\d{1,30}$/.test(chapterId) ? { chapterId } : {};
}

export function readStudyDocumentKey(win: Window, documentId: string): string {
  const doc = win.document;
  const chapter = doc.querySelector<HTMLInputElement>('#curChapterId')?.value ?? '';
  const identity = `${win.location.href}|${chapter}`;
  let hash = 2166136261;
  for (let index = 0; index < identity.length; index += 1) hash = Math.imul(hash ^ identity.charCodeAt(index), 16777619);
  return `${documentId}:${(hash >>> 0).toString(36)}`;
}

/** Inspect this document only. Parent/child reader ownership prevents duplicate page jumps. */
export function discoverStudyTasks(win: StudyPageWindow, documentKey: string): StudyDiscovery {
  const doc = win.document;
  const entries: DiscoveredStudyTask[] = [];
  const warnings: string[] = [];
  const candidates: Array<{ type: StudyTaskType; element: Element }> = [];
  const video = doc.querySelector('#video,#audio');
  const test = doc.querySelector('.TiMu');
  const completedTest = Array.from(doc.querySelectorAll('.testTit_status_complete')).find(visible);
  const pdfFrame = findPdfReaderFrame(doc);
  const courseware = doc.querySelector('#img.imglook')
    ?? (pdfFrame && frameJobId(pdfFrame) ? pdfFrame : null)
    ?? (isPdfCoursewareWindow(win) ? doc.documentElement : null);
  const audioPpt = doc.querySelector('.swiper-container');
  const timedReader = doc.querySelector('iframe[name="bookifame"][src*="timing"]');
  const hyperlink = doc.querySelector('#hyperlink');
  const isReader = /\/readsvr\/book\/mooc/.test(win.location.pathname);
  let readerLoading = false;
  const finishedJobIds = new Set<string>();
  if (video) candidates.push({ type: 'video', element: video });
  else if (completedTest) {
    const jobId = taskJobId(win, metadata(win, test ?? completedTest));
    if (jobId) finishedJobIds.add(jobId);
  } else if (test) candidates.push({ type: 'chapter-test', element: test });
  else if (courseware) candidates.push({ type: 'courseware', element: courseware });
  else if (timedReader) {
    try {
      const child = (timedReader as HTMLIFrameElement).contentWindow;
      if (child && /\/readsvr\/book\/mooc/.test(child.document.location.pathname)) {
        candidates.push({ type: 'book', element: timedReader });
      } else readerLoading = true;
    } catch {
      // Cross-origin readers are discovered by their own MAIN controller.
      warnings.push('阅读子页面跨域，将由子页面任务标识与当前章节任务点清单核验。');
    }
  }
  else if (audioPpt) candidates.push({ type: 'audio-ppt', element: audioPpt });
  else if (hyperlink) candidates.push({ type: 'hyperlink', element: hyperlink });
  else if (isReader && !parentOwnsReader(win)) candidates.push({ type: 'book', element: doc.documentElement });

  for (const candidate of candidates) {
    const task = matchTask(win, candidate.type, candidate.element);
    if (task) {
      entries.push({ task, owner: win, element: candidate.element });
      if (!task.isTaskPoint && task.type !== 'chapter-test') warnings.push('子页面任务需由当前章节任务点清单核验，未经核验不会执行。');
    }
    else {
      const data = metadata(win, candidate.element);
      const jobId = taskJobId(win, data, candidate.element);
      const attached = ancestry(win).some(owner => attachmentList(owner)?.some(item => attachmentId(item) === jobId));
      if (!attached) warnings.push(`已发现${titleFor(undefined, candidate.type)}，但无法关联未完成任务点，已保留人工处理。`);
    }
  }
  const isCard = Boolean(readStudyCardLocation(win.location.href));
  const list = isCard ? attachmentList(win) : undefined;
  const pending = new Set<string>();
  const unsupportedMap = new Map<string, StudyUnsupportedJob>();
  let pendingWithoutId = false;
  for (const item of list ?? []) {
    const jobId = attachmentId(item);
    if (truth(item.isPassed) && jobId) finishedJobIds.add(jobId);
    else if (truth(item.job)) {
      if (jobId) {
        pending.add(jobId);
        const reason = unsupportedReasonOf(item.type, item.property?.module);
        if (reason && !unsupportedMap.has(jobId)) {
          unsupportedMap.set(jobId, { jobId, title: unsupportedTitleOf(item.property, reason), reason });
        }
      } else pendingWithoutId = true;
    }
  }
  if (isCard) for (const frame of doc.querySelectorAll('iframe')) {
    const data = readData(frame);
    const jobId = frameJobId(frame);
    if (truth(data?.isPassed) || frame.parentElement?.classList.contains('ans-job-finished')) {
      if (jobId) finishedJobIds.add(jobId);
    } else if (truth(data?.job) || truth(data?.isJob) || truth(data?.isTaskPoint)) {
      if (jobId) {
        pending.add(jobId);
        const reason = unsupportedReasonOf(data?.type, data?.module);
        if (reason && !unsupportedMap.has(jobId)) {
          unsupportedMap.set(jobId, { jobId, title: unsupportedTitleOf(data, reason), reason });
        }
      } else pendingWithoutId = true;
    }
  }
  for (const jobId of finishedJobIds) {
    pending.delete(jobId);
    unsupportedMap.delete(jobId);
  }
  const unsupportedJobs = [...unsupportedMap.values()];
  return { documentKey, tasks: entries.map(entry => entry.task), entries,
    ...snapshotScope(win),
    ...(list ? { attachmentInventoryReady: true } : {}),
    ...(list || pending.size ? { attachmentJobIds: [...pending] } : {}),
    ...(finishedJobIds.size ? { finishedJobIds: [...finishedJobIds] } : {}),
    ...(unsupportedJobs.length ? { unsupportedJobs } : {}),
    cardReady: isCard && !readerLoading && !pendingWithoutId && doc.readyState !== 'loading',
    ...(warnings.length ? { warning: warnings.join(' ') } : {}) };
}
