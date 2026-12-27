export const answerExchangeStyles = `
.answer-exchange [hidden] { display: none !important; }
.answer-exchange-content { display: grid; gap: 8px; }
.answer-exchange-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-width: 0; }
.answer-exchange-count { color: var(--text-muted); font-size: 11px; font-variant-numeric: tabular-nums; white-space: nowrap; }
.answer-exchange-hint { margin: 0; color: var(--text-muted); font-size: 11px; line-height: 1.5; overflow-wrap: anywhere; }
.answer-exchange-actions { display: flex; flex-wrap: wrap; gap: 6px; }
.answer-exchange-input { box-sizing: border-box; width: 100%; min-height: 92px; padding: 8px; resize: vertical; color: var(--text-primary); background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-sm); font: 12px/1.55 Consolas, "Microsoft YaHei", monospace; }
.answer-exchange-input:focus-visible { border-color: var(--primary); box-shadow: 0 0 0 3px var(--tint-bg); }
.answer-exchange-input:disabled { opacity: .55; background: var(--surface-muted); }
.answer-exchange-file-label { position: relative; cursor: pointer; overflow: hidden; }
.answer-exchange-file-label[data-disabled="true"] { opacity: .52; cursor: not-allowed; }
.answer-exchange-file { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: inherit; }
.answer-exchange-bank-line { display: flex; align-items: center; justify-content: space-between; gap: 6px; padding-top: 8px; border-top: 1px solid var(--border-inner); }
.answer-exchange-preview { display: grid; gap: 7px; padding: 9px; border: 1px solid var(--tint-border); border-radius: var(--radius-md); background: var(--surface-page); }
.answer-exchange-results { display: grid; gap: 5px; max-height: 170px; overflow-y: auto; list-style: none; margin: 0; padding: 0; scrollbar-width: thin; }
.answer-exchange-results li { display: grid; gap: 2px; font-size: 11px; line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere; }
.answer-exchange-results strong { color: var(--text-title); font-weight: 600; }
.answer-exchange-entry { border: 1px solid var(--border-inner); border-radius: var(--radius-sm); background: var(--surface); overflow: hidden; }
.answer-exchange-entry summary { padding: 5px 8px; cursor: pointer; white-space: normal; color: var(--text-title); font-weight: 500; }
.answer-exchange-entry summary:hover { background: var(--surface-page); }
.answer-exchange-entry pre { margin: 0; padding: 6px 8px; border-top: 1px solid var(--border-inner); font: inherit; white-space: pre-wrap; overflow-wrap: anywhere; }
.answer-exchange-confirm { padding: 8px; border: 1px solid var(--warning-border); border-radius: var(--radius-sm); background: var(--warning-bg); color: var(--warning-text); }
.answer-exchange-confirm p { margin: 0 0 6px; font-size: 11px; line-height: 1.5; }
.answer-exchange-confirm .button + .button { margin-left: 6px; }
`;
