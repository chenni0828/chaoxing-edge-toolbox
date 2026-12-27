export const questionAnswerStyles = `
.question-answer-view { display: grid; gap: 8px; }
.answer-embedded-bar { display: grid; gap: 6px; padding: 8px 10px; border: 1px solid var(--border-inner); border-radius: var(--radius-md); background: var(--surface-page); }
.answer-source-alert { display: grid; gap: 6px; padding-top: 2px; }
.answer-settings-actions, .answer-actions, .answer-result-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.question-answer-view .cx-hero-actions > [data-answer-action="stop"] { flex: 1 1 auto; }
.answer-review-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.answer-review-status { margin: 0; color: var(--text-muted); font-size: 11px; line-height: 1.5; overflow-wrap: anywhere; }
.answer-review-status[data-kind="error"], .answer-review-status[data-kind="suspect"] { color: var(--error-text); }
.answer-review-status[data-kind="uncertain"] { color: var(--warning-text); }
.answer-review-status[data-kind="info"] { color: var(--primary-hover); }
.answer-progress { margin: 0; color: var(--text-title); font-size: 12px; font-weight: 600; font-variant-numeric: tabular-nums; line-height: 1.45; }

/* Bounded question grid keeps active question card visible on long papers. */
.answer-grid-header { display: flex; align-items: flex-start; justify-content: space-between; gap: 6px; flex-wrap: wrap; }
.answer-grid-caption { color: var(--text-muted); font-size: 11px; line-height: 1.5; }
.answer-grid-legend { font-size: 11px; color: var(--text-muted); }
.answer-grid-legend > summary { display: inline-flex; align-items: center; gap: 4px; cursor: pointer; list-style: none; color: var(--primary); font-weight: 500; user-select: none; }
.answer-grid-legend > summary::-webkit-details-marker { display: none; }
.answer-grid-legend > summary::before { content: "?"; display: inline-grid; place-items: center; width: 15px; height: 15px; border: 1px solid var(--tint-border); border-radius: 50%; background: var(--tint-bg); color: var(--primary-hover); font-size: 10px; font-weight: 700; }
.answer-grid-legend[open] { width: 100%; }
.answer-legend-list { display: flex; flex-wrap: wrap; gap: 5px 10px; margin-top: 6px; padding: 6px 8px; border: 1px solid var(--border-inner); border-radius: var(--radius-sm); background: var(--surface-page); }
.answer-legend-item { display: inline-flex; align-items: center; gap: 4px; color: var(--text-body); font-size: 11px; }
.answer-legend-swatch { display: inline-block; width: 10px; height: 10px; border-radius: 3px; border: 1px solid var(--border); background: var(--surface); }
.answer-legend-swatch.is-filled { background: var(--tint-bg); border-color: var(--tint-border); }
.answer-legend-swatch.is-warning { background: var(--warning-bg); border-color: var(--warning-border); }
.answer-legend-swatch.is-suspect { background: var(--error-bg); border-color: var(--error-border); }
.answer-legend-swatch.is-uncertain { background: var(--warning-bg); border-color: #d97706; }
.answer-question-grid {
  display: grid; grid-template-columns: repeat(auto-fill, minmax(34px, 1fr)); gap: 5px;
  max-height: 92px; overflow: auto; overscroll-behavior: contain; padding: 2px;
  scrollbar-width: thin; scrollbar-color: var(--border) transparent;
}
.answer-question-grid .button { min-width: 0; min-height: 26px; padding: 2px 4px; border-radius: var(--radius-xs); font-size: 11px; font-variant-numeric: tabular-nums; }
.answer-question-grid .button[data-phase="filled"], .answer-question-grid .button[data-phase="existing"] { background: var(--tint-bg); border-color: var(--tint-border); color: var(--primary-hover); }
.answer-question-grid .button[data-phase="error"], .answer-question-grid .button[data-phase="needs-review"], .answer-question-grid .button[data-phase="unsupported"] { background: var(--warning-bg); border-color: var(--warning-border); color: var(--warning-text); }
.answer-question-grid .button[data-phase="querying"] { border-color: var(--primary); color: var(--primary-hover); }
.answer-question-grid .button[data-review="suspect"] { border-color: var(--error-border); color: var(--error-text); background: var(--error-bg); }
.answer-question-grid .button[data-review="uncertain"] { border-color: var(--warning-border); color: var(--warning-text); background: var(--warning-bg); }
.answer-question-grid .button[aria-pressed="true"] { border-color: var(--primary); box-shadow: inset 0 0 0 1px var(--primary); font-weight: 700; }

.answer-results { display: grid; gap: 8px; list-style: none; margin: 0; padding: 0; }
.answer-result { display: grid; gap: 7px; padding: 10px; min-width: 0; border: 1px solid var(--border-inner); border-radius: var(--radius-md); background: var(--surface-page); }
.answer-result[data-review="suspect"] { border-color: var(--error-border); box-shadow: inset 3px 0 0 var(--error-text); }
.answer-result[data-review="uncertain"] { border-color: var(--warning-border); box-shadow: inset 3px 0 0 var(--warning-text); }
.answer-result-heading { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.answer-result-title { min-width: 0; color: var(--text-title); font-size: 12px; font-weight: 600; overflow-wrap: anywhere; }
.answer-result-stem { margin: 0; color: var(--text-primary); font-size: 12.5px; line-height: 1.6; white-space: pre-wrap; overflow-wrap: anywhere; }
.answer-result-message { margin: 0; color: var(--text-muted); font-size: 11px; line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere; }
.answer-question-content, .answer-field, .answer-child { display: grid; gap: 5px; min-width: 0; color: var(--text-body); font-size: 12px; line-height: 1.55; white-space: pre-wrap; overflow-wrap: anywhere; }
.answer-field p, .answer-child p { margin: 0; }
.answer-field, .answer-child { padding-top: 6px; border-top: 1px solid var(--border-inner); }
.answer-program-language { margin: 0; color: var(--text-muted); font-size: 11px; }
.answer-options { display: grid; gap: 4px; margin: 0; padding: 0; list-style: none; }
.answer-options li { padding: 5px 8px; border: 1px solid var(--border-inner); border-radius: var(--radius-xs); background: var(--surface); }
.answer-question-images { display: grid; gap: 8px; }
.answer-question-image { margin: 0; min-width: 0; }
.answer-question-image img { display: block; max-width: 100%; height: auto; max-height: 240px; object-fit: contain; border-radius: var(--radius-xs); }
.answer-image-caption, .answer-image-error { color: var(--text-muted); font-size: 11px; line-height: 1.5; }

.answer-current { padding: 8px 9px; border: 1px solid var(--border-inner); border-radius: var(--radius-sm); background: var(--surface); }
.answer-answer-label { color: var(--text-muted); font-size: 11px; }
.answer-current pre { margin: 4px 0 0; color: var(--text-primary); white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; font-size: 12px; line-height: 1.6; }
.answer-current pre[data-code="true"], .answer-review-suggestion pre[data-code="true"] { max-height: 220px; overflow: auto; font-family: Consolas, monospace; font-size: 11.5px; }

.answer-review { display: grid; gap: 6px; padding: 8px 9px; border: 1px solid var(--border-inner); border-radius: var(--radius-sm); background: var(--surface); }
.answer-review-heading, .answer-review-reason { margin: 0; color: var(--text-body); font-size: 12px; line-height: 1.55; white-space: pre-wrap; overflow-wrap: anywhere; }
.answer-review-heading { font-weight: 600; }
.answer-review-suggestion pre { margin: 4px 0 0; white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; font-size: 12px; line-height: 1.6; }
.answer-result[data-review="suspect"] .answer-review { border-color: var(--error-border); background: var(--error-bg); }
.answer-result[data-review="suspect"] .answer-review-heading { color: var(--error-text); }
.answer-result[data-review="uncertain"] .answer-review { border-color: var(--warning-border); background: var(--warning-bg); }
.answer-result[data-review="uncertain"] .answer-review-heading { color: var(--warning-text); }

.answer-result-meta { display: flex; flex-wrap: wrap; gap: 4px 8px; color: var(--text-muted); font-size: 11px; line-height: 1.45; overflow-wrap: anywhere; }
.answer-result-tags { color: var(--primary-hover); }
.answer-result-preview pre { margin: 0; white-space: pre-wrap; overflow-wrap: anywhere; font: inherit; font-size: 12px; line-height: 1.55; }
.answer-result-actions { padding-top: 6px; border-top: 1px solid var(--border-inner); }
.answer-result-actions [data-answer-action="copy-question"] { margin-left: auto; }
.answer-replace-confirm { padding: 8px; border: 1px solid var(--warning-border); border-radius: var(--radius-sm); color: var(--warning-text); background: var(--warning-bg); }
.answer-replace-confirm p { margin: 0 0 6px; font-size: 11px; line-height: 1.5; }
.answer-replace-confirm .button + .button { margin-left: 6px; }

.answer-paper-footer { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 6px; }
.answer-copy-status { margin: 0; color: var(--text-muted); font-size: 11px; line-height: 1.5; }
.answer-copy-fallback { box-sizing: border-box; width: 100%; min-height: 100px; padding: 8px; resize: vertical; color: var(--text-primary); background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius-sm); font: 12px/1.55 Consolas, "Microsoft YaHei", monospace; }
.page-tools-workspace { display: grid; gap: 8px; }
`;
