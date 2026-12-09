// Narrowly scoped, low-specificity defaults. Consumers only place the host.
export const MULTIPLAYER_STATUS_CSS = `
:where(.gk-multiplayer-status) {
    position: relative; color: var(--gk-status-text, #f4f5f7);
    font: 500 11px/1.4 system-ui, sans-serif; font-variant-numeric: tabular-nums;
}
:where(.gk-multiplayer-status) > :where(summary) {
    display: flex; align-items: center; width: fit-content; max-width: 100%;
    min-height: 30px; padding: 0; cursor: pointer; list-style: none; pointer-events: auto;
}
:where(.gk-multiplayer-status) > :where(summary)::-webkit-details-marker { display: none; }
:where(.gk-status-line) {
    display: inline-flex; align-items: center; gap: 3px; padding: 1px 5px;
    border-radius: 4px; background: var(--gk-status-bg, #181a20dc);
    font-size: var(--gk-status-font-size, 10px); line-height: 1.4;
    overflow-wrap: anywhere;
}
:where(.gk-status-line)::after { content: '▾'; opacity: .85; }
:where(.gk-multiplayer-status[open]) :where(.gk-status-line)::after { content: '▴'; }
:where(.gk-multiplayer-status[data-waiting]) :where(.gk-status-line) { color: var(--gk-status-wait, #ffda9e); }
:where(.gk-multiplayer-status) > :where(summary:focus-visible) { outline: 2px solid currentColor; outline-offset: 1px; }
:where(.gk-multiplayer-status) > :where(strong, dl) {
    display: block; margin: 0; background: var(--gk-status-panel, #181a20f5);
}
:where(.gk-multiplayer-status) > :where(strong) {
    border-radius: 6px 6px 0 0; padding: 7px 9px 2px;
}
:where(.gk-multiplayer-status) > :where(dl) {
    display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 3px 7px;
    padding: 5px 9px 8px; max-height: min(52vh, 345px);
    overflow: auto; border-radius: 0 0 6px 6px; pointer-events: auto;
}
:where(.gk-multiplayer-status) :where(dd) { margin: 0; text-align: right; }
`;
