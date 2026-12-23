export interface BootState {
    /** The stage that changed last; null before any stage begins. */
    readonly stage: string | null;
    readonly completed: number;
    /** null while the stage total is unknown. */
    readonly total: number | null;
    /** 0..1, never decreases. Sum of weight × completed/total over stages ÷ sum of weights; an unknown-total stage counts 0 until finished. */
    readonly overall: number;
    /** Set once by `fail()`. */
    readonly failed?: Error;
}
export interface Boot {
    readonly state: BootState;
    /** Adds a listener; returns a function that removes it. */
    subscribe(listener: (state: BootState) => void): () => void;
    /** Starts a stage once. `total` is the real count of work items, or null when unknown. 0 finishes it at once. */
    begin(stage: string, total?: number | null): void;
    /** Adds `count` (default 1) completed items. Reaching `total` finishes the stage. */
    advance(stage: string, count?: number): void;
    /** Finishes a begun stage. A known total must already be reached. */
    finish(stage: string): void;
    /** Ends loading: overall becomes 1. Later calls are ignored. */
    complete(): void;
    /** Ends loading as failed: `state.failed` is set. Later calls are ignored. Retry is a full page reload. */
    fail(error: unknown): void;
    /**
     * Begins `stage` with the unique URL count and fetches every URL in parallel with `<link rel=modulepreload>`,
     * advancing once per loaded file. Use the same URLs a later import() resolves to so the module map is reused.
     * Rejects after all settle when any failed.
     */
    preloadModules(urls: string[], options: { stage: string }): Promise<void>;
    /**
     * Begins `stage` with the entry count, then for every entry in parallel: fetches `base + file`, checks its
     * SHA-256 against the pinned value, imports those exact bytes (blob URL) and advances once. Files must be
     * single-file modules without relative imports. Works in a Worker. Rejects after all settle when any failed
     * (HTTP error, hash mismatch, evaluation error). Resolves to a frozen `{ name: namespace }`.
     */
    importPinnedModules<T extends Record<string, { file: string; sha256: string }>>(
        pin: { base: string; modules: T },
        options: { stage: string },
    ): Promise<{ readonly [K in keyof T]: any }>;
}
export function createBoot(options: {
    /** Weight is the stage's share of the overall bar. */
    stages: { id: string; weight: number }[];
    onChange?: (state: BootState) => void;
}): Boot;
/**
 * Draws `overall` into a `<progress>` and a text into `label`. With `text`, the game owns the whole string
 * (return null to leave the label untouched). Without it the default is `name n/N · P%`: name is
 * `labels[stage]` or the stage id, an unknown-total stage reads `name · P%`, `done` replaces it at 100%,
 * a failure shows its message, and the label is left untouched until the first stage begins.
 * `labels`/`done` cannot be combined with `text`. Returns an unbind function.
 */
export function bindBootProgress(
    boot: Boot,
    options: {
        progress: HTMLProgressElement;
        label?: Element | null;
        text?: (state: BootState) => string | null;
        labels?: Record<string, string>;
        done?: string;
    },
): () => void;
/** Resolves after the next paint opportunity, or after 80ms when rAF is paused (hidden tab). */
export function yieldFrame(): Promise<void>;
export type LoadMode = 'full' | 'idle';
export const LOAD_MODES: readonly LoadMode[];
export function normalizeLoadMode(mode?: LoadMode | null, fallback?: LoadMode): LoadMode;
export interface ScheduledLoad<T> {
    promise: Promise<T>;
    readonly started: boolean;
    promote(): void;
    cancel(): boolean;
}
export function scheduleLoad<T>(mode: LoadMode, start: () => T | Promise<T>): ScheduledLoad<T>;
