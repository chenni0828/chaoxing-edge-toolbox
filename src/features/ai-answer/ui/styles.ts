export const aiAnswerStyles = `
.ai-answer-view { display: grid; gap: 8px; }
.ai-card-label { display: block; margin: 0 0 6px; color: var(--text-muted); font-size: 11px; font-weight: 600; }
.ai-question .ai-card-label { margin-bottom: 0; }
.question-text { margin: 0; color: var(--text-primary); white-space: pre-wrap; overflow-wrap: anywhere; font-size: 12.5px; line-height: 1.6; max-height: 180px; overflow: auto; overscroll-behavior: contain; scrollbar-width: thin; }
.question-meta { margin: 0; padding-top: 6px; border-top: 1px solid var(--border-inner); color: var(--text-muted); font-size: 11px; line-height: 1.5; overflow-wrap: anywhere; }
.answer-preview { display: grid; gap: 0; }
.answer-editor { height: 180px; background: var(--surface-page); font: 12.5px/1.65 -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif; }
`;
