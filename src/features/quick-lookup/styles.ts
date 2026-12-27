export const quickLookupStyles = `
.quick-lookup-view { display: grid; gap: 8px; }
.quick-lookup-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.quick-lookup-shortcut { color: var(--text-muted); font-size: 10.5px; }
.quick-lookup-input { box-sizing: border-box; width: 100%; min-height: 78px; max-height: 180px; padding: 8px; resize: vertical; border: 1px solid var(--border); border-radius: var(--radius-sm); background: var(--surface); color: var(--text-primary); font: 12px/1.55 -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif; }
.quick-lookup-input:focus-visible { border-color: var(--primary); box-shadow: 0 0 0 3px var(--tint-bg); }
.quick-lookup-input:disabled { opacity: .55; background: var(--surface-muted); }
.quick-lookup-controls { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
.quick-lookup-source { flex: 1 1 140px; min-width: 0; min-height: var(--control-height-sm); padding: 3px 7px; border: 1px solid var(--border); border-radius: var(--radius-sm); background: var(--surface); color: var(--text-title); font-size: 11.5px; }
.quick-lookup-source:focus-visible { border-color: var(--primary); box-shadow: 0 0 0 3px var(--tint-bg); }
.quick-lookup-config-links { display: inline-flex; align-items: center; gap: 4px; flex: 0 0 auto; }
.quick-lookup-result-head { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.quick-lookup-answer { margin: 0; padding: 8px 9px; border: 1px solid var(--border-inner); border-radius: var(--radius-sm); background: var(--surface); color: var(--text-primary); font: 12px/1.6 -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif; white-space: pre-wrap; overflow-wrap: anywhere; max-height: 220px; overflow: auto; scrollbar-width: thin; }
.quick-lookup-tags { color: var(--primary-hover); font-size: 11px; line-height: 1.45; }
.quick-lookup-matches { display: grid; gap: 6px; }
.quick-lookup-match-body p { margin: 0; color: var(--text-body); font-size: 11.5px; line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere; }
.quick-lookup-match-body pre { margin: 0; padding: 6px 8px; border-radius: var(--radius-xs); background: var(--surface-page); color: var(--text-primary); font: 11.5px/1.55 inherit; white-space: pre-wrap; overflow-wrap: anywhere; }
`;
