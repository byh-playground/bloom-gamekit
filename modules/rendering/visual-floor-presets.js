// Visual-floor quality tiers: one tier object for the whole visual floor, not just post-processing.
// A preset is a flat option bag: PostProcess2D constructor fields (hdr, bloomScale) and resolve
// fields (toneMapping, bloomIntensity, vignette, ...) sit side by side, so a game passes the same
// object to both and overrides only the values it cares about. The budget fields (maxDpr,
// particleLimit, trailLimit, shadowLimit) are read by the caller and by the particles/blob-shadow
// constructors, which accept the preset duck-typed and never import rendering.
// Ownership: the tier table lives in rendering because rendering is the base layer every visual
// module already sits on; putting it in particles or blob-shadow would force the others to import
// a sibling for three numbers. The name says visual floor, not post-process, for the same reason:
// renaming back or splitting budgets into per-module presets would give one tier decision three
// owners. (Renamed from POST_PROCESS_QUALITY_PRESETS/resolvePostProcessPreset in 0.70.0.)
// paperTexture stays 0 in every tier: the paper overlay is an opt-in finish, never a default look.
// resolve ignores unknown keys. Values follow the Phase 0 tier table: med is the mobile default
// (HDR + quarter-resolution bloom at the long-proven 0.35 intensity, DPR capped at 2 because
// full-resolution post cost grows with DPR squared), low keeps tone mapping on an RGBA8 target,
// high widens bloom and allows grain. Chromatic aberration stays 0 in every tier: it is a
// per-hit parameter the game raises briefly, not a standing look.

class VisualFloorPresets {
    /**
     * Pick the effective preset for a device, applying the visual-floor fallbacks.
     * @param {object} device WebGLDevice (or a capability bag with the same fields).
     * @param {boolean} [device.halfFloatRenderTargetsSupported] RGBA16F render-target support.
     * @param {number} [device.maxTextures] Texture units; bloom resolve needs two.
     * @param {object} [options]
     * @param {'low'|'med'|'high'} [options.tier='med'] Requested tier; mobile default is med.
     * @param {number} [options.width] CSS viewport width, for the backing-pixel cap.
     * @param {number} [options.height] CSS viewport height, for the backing-pixel cap.
     * @param {number} [options.devicePixelRatio=1] Native DPR before the tier cap.
     * @param {object} [options.overrides] Game-owned values merged over the preset.
     * @returns {object} A mutable copy: preset fields plus requestedTier and the capped dpr.
     *     HDR fallbacks win over overrides, so the result is always constructible on this device.
     */
    static resolveVisualFloorPreset(device, { tier = 'med', width, height, devicePixelRatio = 1, overrides } = {}) {
        if (!Object.hasOwn(VISUAL_FLOOR_QUALITY_PRESETS, tier)) {
            throw new TypeError('Unknown visual floor quality tier: ' + tier);
        }
        if (!Number.isFinite(devicePixelRatio) || devicePixelRatio <= 0) {
            throw new RangeError('devicePixelRatio is out of range');
        }
        const HDR_SUPPORTED = Boolean(device?.halfFloatRenderTargetsSupported) && (device?.maxTextures ?? 0) >= 2;
        let effective = tier;
        if (effective !== 'low' && !HDR_SUPPORTED) {
            effective = 'low';
        }
        if (effective === 'high' && Number.isFinite(width) && Number.isFinite(height)) {
            const DPR = Math.min(devicePixelRatio, VISUAL_FLOOR_QUALITY_PRESETS.high.maxDpr);
            if (width * height * DPR * DPR > MAX_HIGH_BACKING_PIXELS) {
                effective = 'med';
            }
        }
        const PRESET = { ...VISUAL_FLOOR_QUALITY_PRESETS[effective], ...(overrides ?? {}) };
        PRESET.tier = effective;
        PRESET.requestedTier = tier;
        if (!HDR_SUPPORTED && PRESET.hdr) {
            // An override cannot resurrect HDR the device cannot render; keep the floor constructible.
            PRESET.hdr = false;
            PRESET.bloomScale = 0;
            PRESET.bloomIntensity = 0;
        }
        if (!PRESET.hdr) {
            PRESET.bloomScale = 0;
            PRESET.bloomIntensity = 0;
        }
        PRESET.dpr = Math.min(devicePixelRatio, PRESET.maxDpr);
        return PRESET;
    }
}
const RESOLVE_VISUAL_FLOOR_PRESET = VisualFloorPresets.resolveVisualFloorPreset;
export { RESOLVE_VISUAL_FLOOR_PRESET as resolveVisualFloorPreset };
export const VISUAL_FLOOR_QUALITY_PRESETS = Object.freeze({
    low: Object.freeze({
        tier: 'low',
        hdr: false,
        bloomScale: 0,
        bloomIntensity: 0,
        bloomThreshold: 1,
        bloomKnee: 0.5,
        exposure: 1,
        toneMapping: 'filmic',
        vignette: 0.18,
        chromaticAberration: 0,
        saturation: 1,
        contrast: 1,
        splitTone: 0,
        grain: 0,
        paperTexture: 0,
        maxDpr: 1.5,
        particleLimit: 500,
        trailLimit: 8,
        shadowLimit: 128,
    }),
    med: Object.freeze({
        tier: 'med',
        hdr: true,
        bloomScale: 0.25,
        bloomIntensity: 0.35,
        bloomThreshold: 1,
        bloomKnee: 0.5,
        exposure: 1,
        toneMapping: 'filmic',
        vignette: 0.22,
        chromaticAberration: 0,
        saturation: 1,
        contrast: 1,
        splitTone: 0,
        grain: 0,
        paperTexture: 0,
        maxDpr: 2,
        particleLimit: 2000,
        trailLimit: 24,
        shadowLimit: 256,
    }),
    high: Object.freeze({
        tier: 'high',
        hdr: true,
        bloomScale: 0.5,
        bloomIntensity: 0.35,
        bloomThreshold: 1,
        bloomKnee: 0.5,
        exposure: 1,
        toneMapping: 'filmic',
        vignette: 0.22,
        chromaticAberration: 0,
        saturation: 1,
        contrast: 1,
        splitTone: 0,
        grain: 0.015,
        paperTexture: 0,
        maxDpr: 2,
        particleLimit: 6000,
        trailLimit: 64,
        shadowLimit: 512,
    }),
});

// Above this many backing pixels the resolve cost stops being a floor and starts being a budget
// item, so high is capped at med (Phase 0 gate). The DPR cap still applies on top.
const MAX_HIGH_BACKING_PIXELS = 2_500_000;
