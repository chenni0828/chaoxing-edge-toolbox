import { TOOLBOX_LAYOUT } from './layout';

export const toolboxStyles = `
:host { all: initial; color-scheme: light; }
*, *::before, *::after { box-sizing: border-box; }
[hidden] { display: none !important; }
button, input, textarea, select { font: inherit; }
button { cursor: pointer; }
button:disabled { cursor: not-allowed; opacity: .52; }
button, textarea, input, select { -webkit-tap-highlight-color: transparent; }
button:focus-visible, input:focus-visible, textarea:focus-visible, select:focus-visible, summary:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: 2px; }
svg { display: block; flex: 0 0 auto; }

/* Unified floating design tokens: Teal + Slate compact copilot system. */
.panel {
  --primary: #0f766e; --primary-hover: #115e59; --focus-ring: #0d9488; --text-on-primary: #fff;
  --tint-bg: #f0fdfa; --tint-bg-strong: #ccfbf1; --tint-border: #99f6e4; --tint-border-strong: #5eead4;
  --surface: #fff; --surface-page: #f8fafc; --surface-muted: #f1f5f9;
  --border: #cbd5e1; --border-inner: #e2e8f0; --border-strong: #94a3b8;
  --text-primary: #0f172a; --text-title: #334155; --text-body: #475569; --text-muted: #64748b;
  --warning-bg: #fffbeb; --warning-text: #92400e; --warning-border: #fde68a;
  --error-bg: #fef2f2; --error-text: #b91c1c; --error-border: #fecaca;
  --radius-xs: 6px; --radius-sm: 8px; --radius-md: 10px; --radius-lg: 14px;
  --control-height: 32px; --control-height-sm: 28px;
  --font-ui: 13px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI", "Microsoft YaHei", sans-serif;
  --shadow-card: 0 1px 2px #0f172a08;
  --shadow-panel: 0 10px 28px #0f172a18, 0 2px 6px #0f172a0a;
  position: relative; display: flex; flex-direction: column; width: 100%;
  height: var(--toolbox-drag-height, auto);
  max-height: min(var(--toolbox-max-height, calc(100dvh - 24px)), ${TOOLBOX_LAYOUT.expandedMaxHeight}px, 72dvh);
  overflow: hidden; container: toolbox / inline-size; isolation: isolate;
  border: 1px solid var(--border); border-radius: var(--radius-lg);
  background: var(--surface); color: var(--text-primary);
  box-shadow: var(--shadow-panel);
  font: var(--font-ui);
}

/* Single unified header across platforms and compact/expanded modes. */
.header {
  position: relative; flex: 0 0 auto; z-index: 2;
  display: flex; align-items: center; justify-content: space-between; gap: 6px;
  width: 100%; height: ${TOOLBOX_LAYOUT.headerHeight}px; padding: 0 6px 0 8px;
  background: var(--surface-page);
}
:host([data-minimized="false"]) .header { border-bottom: 1px solid var(--border-inner); }
[data-drag-handle] { cursor: move; touch-action: none; user-select: none; }
[data-drag-handle]:focus-visible { outline: 2px solid var(--focus-ring); outline-offset: -3px; }
.brand { display: flex; flex: 1 1 auto; align-items: center; gap: 6px; min-width: 0; overflow: hidden; color: var(--primary); white-space: nowrap; }
.header-copy { display: flex; align-items: center; gap: 6px; min-width: 0; overflow: hidden; }
.header-title { margin: 0; overflow: hidden; color: var(--text-primary); font-size: 13px; font-weight: 600; letter-spacing: .1px; text-overflow: ellipsis; white-space: nowrap; }
.header-platform { flex: 0 0 auto; padding: 1px 6px; border: 1px solid var(--border-inner); border-radius: 999px; background: var(--surface); color: var(--text-muted); font-size: 10px; font-weight: 500; line-height: 1.4; }
.compact-dot { display: none; flex: 0 0 6px; width: 6px; height: 6px; border-radius: 50%; background: var(--border-strong); }
.compact-dot[data-tone="active"] { background: var(--primary); }
.compact-dot[data-tone="warning"] { background: #d97706; }
.compact-dot[data-tone="error"] { background: var(--error-text); }
.compact-dot[data-running="true"] { background: var(--primary); box-shadow: 0 0 0 2px var(--tint-bg-strong); animation: cx-pulse 1.6s ease-in-out infinite; }
.drag-grip { flex: 0 0 auto; color: var(--border-strong); pointer-events: none; }
.header-actions { display: flex; flex: 0 0 auto; align-items: center; gap: 2px; }
.icon-button { display: inline-flex; align-items: center; justify-content: center; flex: 0 0 auto; width: 28px; height: 28px; padding: 0; border: 1px solid transparent; border-radius: var(--radius-xs); background: transparent; color: var(--text-body); }
.icon-button:hover:not(:disabled) { background: var(--tint-bg); color: var(--primary); }
.icon-button:active:not(:disabled) { background: var(--tint-bg-strong); }
.header .icon-button { width: 26px; height: 26px; }
.header .icon-button[aria-pressed="true"] { color: var(--primary-hover); border-color: var(--tint-border); background: var(--tint-bg); }
:host([data-minimized="true"]) .header { padding: 0 5px 0 7px; gap: 4px; }
:host([data-minimized="true"]) .header-title { font-size: 12px; }
:host([data-minimized="true"]) .compact-dot { display: block; }
:host([data-minimized="true"]) .header-platform,
:host([data-minimized="true"]) .drag-grip { display: none; }

/* Hidden stealth dot state */
.floating-dot { display: none; }
:host([data-hidden="true"]) .panel { width: 100%; height: ${TOOLBOX_LAYOUT.dotTargetSize}px; max-height: none; overflow: visible; border: 0; background: transparent; border-radius: 50%; box-shadow: none; }
:host([data-hidden="true"]) .header, :host([data-hidden="true"]) .drawer { display: none; }
:host([data-hidden="true"]) .floating-dot { display: grid; place-items: center; width: 100%; height: ${TOOLBOX_LAYOUT.dotTargetSize}px; padding: 0; border: 0; border-radius: 50%; background: transparent; touch-action: none; cursor: move; }
.floating-dot > span {
  display: block; width: ${TOOLBOX_LAYOUT.dotVisualSize}px; height: ${TOOLBOX_LAYOUT.dotVisualSize}px;
  border: 1px solid rgba(255, 255, 255, 0.34); border-radius: 50%;
  background: rgba(100, 116, 139, 0.36); box-shadow: 0 0 0 1px rgba(15, 23, 42, 0.14);
  opacity: 0.65; pointer-events: none;
  transition: opacity 160ms, transform 160ms, background-color 160ms, border-color 160ms, box-shadow 160ms;
}
.floating-dot:hover > span, .floating-dot:focus-visible > span {
  opacity: 1; transform: scale(1.45);
  background: var(--primary); border-color: rgba(255, 255, 255, 0.85);
  box-shadow: 0 1px 4px rgba(15, 23, 42, 0.28);
}
@keyframes cx-pulse { 0%, 100% { opacity: 1; } 50% { opacity: .45; } }

/* Drawer, sticky status bar, scrollable workspace body */
.drawer { position: relative; flex: 1 1 auto; min-height: 0; z-index: 1; display: flex; flex-direction: column; width: 100%; overflow: hidden; background: var(--surface); transform-origin: top center; }
.status-bar { flex: 0 0 auto; display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 34px; padding: 4px 10px; border-bottom: 1px solid var(--border-inner); background: var(--surface); }
.status-meta { display: flex; align-items: center; gap: 6px; min-width: 0; flex: 1 1 auto; overflow: hidden; }
.status-detail { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--text-muted); font-size: 11px; line-height: 1.4; }
.body { flex: 1 1 auto; min-height: 0; min-width: 0; overflow: auto; overscroll-behavior: contain; padding: 10px; scrollbar-width: thin; scrollbar-color: var(--border) transparent; }
.mini { min-height: 0; overflow: auto; overscroll-behavior: contain; }
[data-workspaces] { display: grid; gap: 8px; min-width: 0; }
.feature-view { display: grid; gap: 8px; min-width: 0; }

/* Unified switch & status primitives */
.switch-label { display: inline-flex; align-items: center; gap: 7px; min-height: 26px; cursor: pointer; color: var(--text-body); font-size: 12px; }
.status-bar .switch-label { flex: 0 0 auto; gap: 6px; font-size: 11px; color: var(--text-muted); }
.switch { appearance: none; position: relative; flex: 0 0 auto; width: 32px; height: 18px; margin: 0; border: 1px solid var(--border-strong); border-radius: 999px; background: var(--border); cursor: pointer; }
.switch::before { content: ""; position: absolute; width: 12px; height: 12px; left: 2px; top: 2px; border-radius: 50%; background: var(--surface); box-shadow: 0 1px 2px #0f172a26; transition: transform .15s; }
.switch:checked { background: var(--primary); border-color: var(--primary); }
.switch:checked::before { transform: translateX(14px); }
.switch:disabled { opacity: .52; cursor: not-allowed; }

.phase-badge { display: inline-flex; align-items: center; gap: 5px; flex: 0 0 auto; padding: 2px 7px; border: 1px solid var(--border-inner); border-radius: var(--radius-xs); color: var(--text-body); font-size: 11px; font-weight: 500; line-height: 1.45; background: var(--surface-page); white-space: nowrap; }
.phase-badge::before { content: ""; width: 5px; height: 5px; flex: 0 0 5px; border-radius: 50%; background: var(--border-strong); }
.phase-badge[data-tone="active"],
.phase-badge[data-phase="running"], .phase-badge[data-phase="confirming"], .phase-badge[data-phase="recovering"],
.phase-badge[data-phase="querying"], .phase-badge[data-phase="filled"], .phase-badge[data-phase="generating"],
.phase-badge[data-phase="complete"] { color: var(--primary-hover); background: var(--tint-bg); border-color: var(--tint-border); }
.phase-badge[data-tone="active"]::before,
.phase-badge[data-phase="running"]::before, .phase-badge[data-phase="confirming"]::before, .phase-badge[data-phase="recovering"]::before,
.phase-badge[data-phase="querying"]::before, .phase-badge[data-phase="filled"]::before, .phase-badge[data-phase="generating"]::before,
.phase-badge[data-phase="complete"]::before { background: var(--primary); }
.phase-badge[data-tone="warning"],
.phase-badge[data-phase="existing"], .phase-badge[data-phase="needs-review"], .phase-badge[data-phase="needs-config"],
.phase-badge[data-phase="blocked"], .phase-badge[data-phase="verification"], .phase-badge[data-phase="manual-play"],
.phase-badge[data-phase="video-quiz"], .phase-badge[data-phase="draft-review"] { color: var(--warning-text); background: var(--warning-bg); border-color: var(--warning-border); }
.phase-badge[data-tone="warning"]::before,
.phase-badge[data-phase="existing"]::before, .phase-badge[data-phase="needs-review"]::before, .phase-badge[data-phase="needs-config"]::before,
.phase-badge[data-phase="blocked"]::before, .phase-badge[data-phase="verification"]::before, .phase-badge[data-phase="manual-play"]::before,
.phase-badge[data-phase="video-quiz"]::before, .phase-badge[data-phase="draft-review"]::before { background: var(--warning-text); }
.phase-badge[data-tone="error"],
.phase-badge[data-phase="error"] { color: var(--error-text); background: var(--error-bg); border-color: var(--error-border); }
.phase-badge[data-tone="error"]::before,
.phase-badge[data-phase="error"]::before { background: var(--error-text); }

/* Shared Workspace Primitives */
.cx-hero { display: grid; gap: 6px; padding: 8px 10px; border: 1px solid var(--border-inner); border-radius: var(--radius-md); background: var(--surface-page); }
.cx-hero-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-width: 0; }
.cx-hero-copy { display: grid; gap: 2px; min-width: 0; flex: 1 1 auto; }
.cx-hero-title { margin: 0; color: var(--text-primary); font-size: 13px; font-weight: 600; line-height: 1.35; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cx-hero-sub { margin: 0; color: var(--text-muted); font-size: 11px; line-height: 1.4; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
.cx-hero-inline-actions { display: flex; flex: 0 0 auto; align-items: center; gap: 4px; }
.cx-hero-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.cx-hero-actions > .button.primary { flex: 1 1 auto; }

.cx-segmented { display: grid; grid-auto-flow: column; grid-auto-columns: minmax(0, 1fr); gap: 3px; padding: 3px; border: 1px solid var(--border-inner); border-radius: var(--radius-md); background: var(--surface-muted); }
.cx-segmented-tab { position: relative; display: inline-flex; align-items: center; justify-content: center; gap: 4px; min-width: 0; height: 26px; padding: 0 6px; border: 1px solid transparent; border-radius: var(--radius-xs); background: transparent; color: var(--text-body); font-size: 12px; font-weight: 500; white-space: nowrap; }
.cx-segmented-tab:hover:not(:disabled):not([aria-selected="true"]) { color: var(--text-primary); background: #ffffff80; }
.cx-segmented-tab[aria-selected="true"] { background: var(--surface); border-color: var(--border-inner); color: var(--primary-hover); font-weight: 600; box-shadow: var(--shadow-card); }
.cx-segmented-tab:focus-visible { outline-offset: -2px; }
.cx-tab-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cx-tab-count { flex: 0 0 auto; font-size: 10px; font-weight: 600; font-variant-numeric: tabular-nums; color: var(--text-muted); }
.cx-segmented-tab[aria-selected="true"] .cx-tab-count { color: var(--primary); }
.cx-tab-dot { flex: 0 0 6px; width: 6px; height: 6px; border-radius: 50%; background: var(--warning-text); }
.cx-tab-dot[data-kind="error"] { background: var(--error-text); }
.cx-tab-dot[data-kind="active"] { background: var(--primary); }
.cx-tab-panel { display: grid; gap: 8px; min-width: 0; }

.cx-card { display: grid; gap: 6px; padding: 8px 10px; border: 1px solid var(--border-inner); border-radius: var(--radius-md); background: var(--surface); min-width: 0; }
.cx-card.muted { background: var(--surface-page); }
.cx-group-title { margin: 0; color: var(--text-title); font-size: 12px; font-weight: 600; line-height: 1.4; }
.cx-form-row { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 26px; min-width: 0; }
.cx-form-row > div, .cx-form-row > span { min-width: 0; flex: 1 1 auto; }
.cx-form-row select { flex: 0 0 auto; width: auto; max-width: 58%; min-height: 26px; padding: 2px 7px; border: 1px solid var(--border); border-radius: var(--radius-sm); background: var(--surface); color: var(--text-title); font-size: 12px; }
.cx-form-row select:hover:not(:disabled) { border-color: var(--border-strong); }
.cx-form-row select:focus-visible { border-color: var(--primary); box-shadow: 0 0 0 3px var(--tint-bg); }
.cx-form-row select:disabled { opacity: .52; cursor: not-allowed; }
.cx-form-stack { display: grid; gap: 4px; min-width: 0; color: var(--text-title); font-size: 12px; }
.cx-form-stack select { width: 100%; min-width: 0; min-height: var(--control-height); padding: 4px 8px; border: 1px solid var(--border); border-radius: var(--radius-sm); background: var(--surface); color: var(--text-title); font-size: 12px; }
.cx-form-stack select:hover:not(:disabled) { border-color: var(--border-strong); }
.cx-form-stack select:focus-visible { border-color: var(--primary); box-shadow: 0 0 0 3px var(--tint-bg); }
.cx-form-stack select:disabled { opacity: .52; cursor: not-allowed; }
.cx-divider { height: 1px; background: var(--border-inner); border: 0; margin: 0; }
.cx-inline-links { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 6px; }

.cx-banner { display: flex; align-items: center; justify-content: space-between; gap: 8px; margin: 0; padding: 7px 9px; border: 1px solid var(--border-inner); border-radius: var(--radius-sm); background: var(--surface-page); color: var(--text-body); font-size: 12px; line-height: 1.5; white-space: pre-wrap; overflow-wrap: anywhere; }
.cx-banner:empty { display: none; }
.cx-banner[data-kind="success"] { border-color: var(--tint-border); background: var(--tint-bg); color: var(--primary-hover); }
.cx-banner[data-kind="warning"] { border-color: var(--warning-border); background: var(--warning-bg); color: var(--warning-text); }
.cx-banner[data-kind="error"] { border-color: var(--error-border); background: var(--error-bg); color: var(--error-text); }
.cx-banner > span { flex: 1 1 auto; min-width: 0; }
.cx-banner > .button, .cx-banner > .text-button { flex: 0 0 auto; }
.cx-paused-banner { margin-bottom: 8px; }

.cx-disclosure { border: 1px solid var(--border-inner); border-radius: var(--radius-md); background: var(--surface); color: var(--text-body); font-size: 12px; overflow: hidden; }
.cx-disclosure > summary { display: flex; align-items: center; justify-content: space-between; gap: 8px; min-height: 30px; padding: 5px 10px; cursor: pointer; list-style: none; color: var(--text-title); font-weight: 500; line-height: 1.4; }
.cx-disclosure > summary::-webkit-details-marker { display: none; }
.cx-disclosure > summary::after { content: ""; flex: 0 0 auto; width: 6px; height: 6px; border-right: 1.5px solid var(--text-muted); border-bottom: 1.5px solid var(--text-muted); transform: rotate(-45deg); transition: transform .15s; margin-right: 2px; }
.cx-disclosure[open] > summary::after { transform: rotate(45deg); }
.cx-disclosure > summary:hover { background: var(--surface-page); }
.cx-disclosure[open] > summary { border-bottom: 1px solid var(--border-inner); background: var(--surface-page); }
.cx-disclosure-body { display: grid; gap: 6px; padding: 8px 10px; }

/* Common controls & typography */
.setting-row, .section-heading, .footer { display: flex; align-items: center; justify-content: space-between; gap: 10px; min-width: 0; }
.setting-row { padding: 9px 10px; background: var(--surface-page); border: 1px solid var(--border-inner); border-radius: var(--radius-md); }
.setting-row > div, .section-heading > div { min-width: 0; }
.setting-title { margin: 0; color: var(--text-title); font-size: 12px; font-weight: 600; line-height: 1.4; }
.description { margin: 2px 0 0; color: var(--text-muted); font-size: 11px; line-height: 1.5; overflow-wrap: anywhere; }
.section-heading { align-items: flex-start; }
.section-title { margin: 0; color: var(--text-primary); font-size: 13px; line-height: 1.45; font-weight: 600; }
.section-heading > .button { flex: 0 0 auto; }

.button { display: inline-flex; align-items: center; justify-content: center; gap: 4px; min-height: var(--control-height); padding: 4px 10px; border: 1px solid var(--border); border-radius: var(--radius-sm); background: var(--surface); color: var(--text-title); font-size: 12px; font-weight: 500; line-height: 1.4; white-space: nowrap; }
.button.compact { min-height: var(--control-height-sm); padding: 3px 8px; font-size: 11px; }
.button:hover:not(:disabled) { background: var(--surface-page); border-color: var(--border-strong); }
.button:active:not(:disabled) { background: var(--surface-muted); }
.button.primary { background: var(--primary); color: var(--text-on-primary); border-color: var(--primary); box-shadow: 0 1px 2px #0f172a12; }
.button.primary:hover:not(:disabled) { background: var(--primary-hover); border-color: var(--primary-hover); }
.button.subtle { color: var(--primary-hover); border-color: var(--tint-border); background: var(--tint-bg); }
.button.subtle:hover:not(:disabled) { background: var(--tint-bg-strong); }
.text-button { display: inline-flex; align-items: center; gap: 4px; min-height: var(--control-height-sm); border: 0; border-radius: var(--radius-xs); color: var(--primary); background: transparent; padding: 3px 6px; font-size: 12px; font-weight: 500; white-space: nowrap; text-decoration: none; }
.text-button:hover:not(:disabled) { background: var(--tint-bg); }
.button { text-decoration: none; }

.empty { margin: 0; padding: 14px 12px; background: var(--surface-page); border: 1px dashed var(--border); border-radius: var(--radius-md); color: var(--text-body); font-size: 12px; line-height: 1.6; overflow-wrap: anywhere; }
.empty p { margin: 0; }
.empty .button { margin-top: 8px; }
.warnings { margin: 0; padding: 8px 10px; background: var(--warning-bg); color: var(--warning-text); border: 1px solid var(--warning-border); border-radius: var(--radius-sm); font-size: 12px; white-space: pre-line; overflow-wrap: anywhere; }
.message, .shell-message { margin: 0; padding: 7px 9px; border: 1px solid var(--tint-border); border-radius: var(--radius-sm); background: var(--tint-bg); color: var(--primary-hover); font-size: 12px; white-space: pre-line; overflow-wrap: anywhere; }
.shell-message { margin-top: 8px; }
.message[data-kind="error"], .shell-message[data-kind="error"] { color: var(--error-text); border-color: var(--error-border); background: var(--error-bg); }
.message[data-kind="info"] { color: var(--text-body); border-color: var(--border-inner); background: var(--surface-page); }
.editor-hint { margin: 0; color: var(--text-muted); font-size: 11px; line-height: 1.55; overflow-wrap: anywhere; }

.footer { margin-top: 8px; padding-top: 7px; border-top: 1px solid var(--border-inner); }
.footer .icon-button { width: 24px; height: 24px; }
.footer-meta { display: grid; gap: 2px; min-width: 0; flex: 1 1 auto; }
.footer-brand-row { display: flex; align-items: center; gap: 6px; min-width: 0; }
.footer-brand { display: inline-flex; align-items: center; gap: 4px; min-width: 0; color: var(--text-title); font: 600 10.5px/1.2 Consolas, monospace; text-decoration: none; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.footer-brand:hover { color: var(--primary); text-decoration: underline; text-underline-offset: 2px; }
.footer-version { flex: 0 0 auto; color: var(--text-muted); font: 10px/1.2 Consolas, monospace; }
.privacy-note { margin: 0; color: var(--text-muted); font-size: 10.5px; line-height: 1.35; overflow-wrap: anywhere; }
.mini-notice { margin: 0; padding: 5px 8px; color: var(--error-text); font-size: 11px; border-top: 1px solid var(--border-inner); overflow-wrap: anywhere; }

button, .switch, select, textarea { transition: background-color 140ms, color 140ms, border-color 140ms, box-shadow 140ms; }
@container toolbox (max-width: 280px) {
  .body { padding: 8px; }
  .section-heading { flex-wrap: wrap; gap: 6px; }
  .section-heading > .button { width: 100%; }
  .cx-form-row { flex-wrap: wrap; }
  .cx-form-row select { max-width: 100%; width: 100%; }
}
@media (prefers-reduced-motion: reduce) { *, *::before, *::after { transition: none !important; animation: none !important; } }
`;
