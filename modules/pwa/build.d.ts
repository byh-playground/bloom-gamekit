import type { BrowserType } from 'playwright';

/** Types for `dist/pwa-build.mjs`. Every path is relative to the current working directory (the game root). */
export function buildPwa(options: {
    /** Playwright `chromium`, passed in so this module never resolves the game's node_modules. */
    chromium: BrowserType;
    name: string;
    shortName: string;
    description: string;
    lang: string;
    /** Square SVG with a viewBox. */
    icon: string;
    /** Square full-bleed SVG for maskable and apple-touch icons. Without it, `icon` is placed in the 80% safe zone on `backgroundColor`. */
    maskableIcon?: string;
    /** 1200:630 SVG with a viewBox for the OG/Twitter share image. */
    share: string;
    /** `#rrggbb` */
    themeColor: string;
    /** `#rrggbb` */
    backgroundColor: string;
    /** Relative to the manifest (the out folder), e.g. './'. */
    startUrl: string;
    /** Relative folder that contains startUrl, e.g. './'. */
    scope: string;
    /** Published https URL of the out folder, ending with '/'. Used for absolute og:image and og:url. */
    siteUrl: string;
    /** Opt in to cross-origin isolation for the published entry and its same-entry previews. */
    crossOriginIsolation?: boolean;
    /** Extra served JS/CSS directories beyond the HTML entry graph. Paths must be inside out. */
    assetDirectories?: readonly string[];
    /** HTML file inside out whose `<!-- bloom-pwa:start -->` … `<!-- bloom-pwa:end -->` block is rewritten. */
    html: string;
    /** Served root folder. sw.js and manifest.webmanifest are written here. sw.js does not depend on the game's files, so a deploy needs no regeneration. */
    out: string;
    /** true: write nothing and throw if any output would change. */
    check: boolean;
}): Promise<{ files: string[]; changed: string[] }>;

/** Fast release URL generation/check without Chromium or other PWA outputs. */
export function buildPwaRelease(options: {
    html: string;
    out: string;
    assetDirectories?: readonly string[];
    check: boolean;
}): Promise<{ changed: string[] }>;

export function buildPwaSimulationAssets(options: {
    out: string;
    assetDirectory: string;
    entry: string;
    runtime: Uint8Array;
    host: { bytes: Uint8Array; sha256: string };
    worker: { bytes: Uint8Array; sha256: string };
    check?: boolean;
}): Promise<{ changed: string[] }>;
