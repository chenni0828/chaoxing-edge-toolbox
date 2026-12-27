export const chapterStudyStyles = `
.chapter-study-view { display: grid; gap: 8px; }
.study-answer-source { display: grid; gap: 6px; }
.study-source-actions { display: flex; flex-wrap: wrap; gap: 6px; }
.study-preference-feedback { margin: 0; color: var(--primary); font-size: 11px; line-height: 1.45; overflow-wrap: anywhere; }
.study-notifications { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.study-notifications .cx-form-row { flex: 1 1 auto; }
.study-skipped ul { max-height: 160px; overflow: auto; overscroll-behavior: contain; margin: 0; padding: 0 0 0 18px; scrollbar-width: thin; font-size: 11.5px; line-height: 1.55; }
.study-skipped li + li { margin-top: 4px; }
.study-skipped li { white-space: pre-wrap; overflow-wrap: anywhere; }
`;
