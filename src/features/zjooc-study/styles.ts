export const zjoocStudyStyles = `
.zjooc-study-view { display: grid; gap: 8px; }
.zjooc-enable { cursor: pointer; }
.zjooc-pending ul, .zjooc-skipped ul { max-height: 160px; overflow: auto; overscroll-behavior: contain; margin: 0; padding: 0 0 0 18px; scrollbar-width: thin; font-size: 11.5px; line-height: 1.55; }
.zjooc-pending li + li, .zjooc-skipped li + li { margin-top: 4px; }
.zjooc-pending li, .zjooc-skipped li { white-space: pre-wrap; overflow-wrap: anywhere; }
`;
