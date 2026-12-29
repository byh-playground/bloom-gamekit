// Full-screen shader passes over an opaque, linear 2D scene. UI is drawn after resolve.

class PostProcess2d {
    static resolveFragment(bloom) {
        // Grading uniforms are packed to keep the resolve a single draw with no extra pass:
        // u_grade = (saturation, contrast, splitTone, vignette),
        // u_fx = (chromaticAberrationPx, grain, grainSeed, paperTexture).
        // Every default is neutral, so an unconfigured resolve is byte-identical to the plain tone/sRGB path.
        return `#version 300 es
precision highp float;
uniform highp sampler2D u_scene;
uniform float u_exposure;
uniform int u_tone;
uniform vec2 u_texel;
uniform vec4 u_grade;
uniform vec4 u_fx;
uniform float u_paperScale;
${bloom ? 'uniform highp sampler2D u_bloom; uniform float u_bloomIntensity;' : ''}
in vec2 v_uv;
out vec4 fragColor;
vec3 scene(vec2 uv) {
    return clamp(texture(u_scene, uv).rgb, 0.0, 65504.0);
}
float paperHash(vec2 cell) {
    return fract(sin(dot(cell, vec2(127.1, 311.7))) * 43758.5453);
}
float paperNoise(vec2 p) {
    vec2 cell = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(paperHash(cell), paperHash(cell + vec2(1.0, 0.0)), u.x),
               mix(paperHash(cell + vec2(0.0, 1.0)), paperHash(cell + vec2(1.0, 1.0)), u.x), u.y);
}
void main() {
    vec3 c;
    if (u_fx.x > 0.0) {
        // Chromatic aberration: three scene samples, radial offset reaching u_fx.x pixels at the edge.
        // Only paid while the caller raises it (e.g. on hit); the neutral default keeps one sample.
        vec2 offset = (v_uv - 0.5) * (2.0 * u_fx.x) * u_texel;
        c = vec3(scene(v_uv + offset).r, scene(v_uv).g, scene(v_uv - offset).b);
    } else {
        c = scene(v_uv);
    }
    ${bloom ? 'c += clamp(texture(u_bloom, v_uv).rgb, 0.0, 65504.0) * u_bloomIntensity;' : ''}
    c *= u_exposure;
    if (u_tone == 1) {
        c = c / (1.0 + c);
    } else if (u_tone == 2) {
        // ACES-style filmic fit (not the complete ACES color transform).
        c = (c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14);
    }
    c = clamp(c, 0.0, 1.0);
    // Display-referred grading after tone mapping: contrast, saturation, split tone.
    c = clamp((c - 0.5) * u_grade.y + 0.5, 0.0, 1.0);
    float luma = dot(c, vec3(0.2126, 0.7152, 0.0722));
    c = clamp(mix(vec3(luma), c, u_grade.x), 0.0, 1.0);
    vec3 split = mix(vec3(0.92, 0.97, 1.08), vec3(1.06, 1.0, 0.92), luma);
    c = clamp(c * mix(vec3(1.0), split, u_grade.z), 0.0, 1.0);
    if (u_grade.w > 0.0) {
        float aspect = u_texel.y / u_texel.x;
        vec2 p = (v_uv - 0.5) * vec2(aspect, 1.0);
        float r = length(p) / (0.5 * length(vec2(aspect, 1.0)));
        c *= 1.0 - u_grade.w * smoothstep(0.65, 1.05, r);
    }
    if (u_fx.y > 0.0) {
        float hash = fract(sin(dot(gl_FragCoord.xy + u_fx.z, vec2(12.9898, 78.233))) * 43758.5453);
        c = clamp(c + (hash - 0.5) * u_fx.y, 0.0, 1.0);
    }
    if (u_fx.w > 0.0) {
        // Paper texture overlay (opt-in, default 0): static screen-space value noise,
        // two octaves plus stretched fiber streaks. It does not move with the world;
        // it is a surface finish over flat vector color, not a world texture.
        vec2 p = gl_FragCoord.xy * u_paperScale;
        float grain = paperNoise(p * 0.32) * 0.62 + paperNoise(p * 1.35) * 0.38;
        float fiber = paperNoise(vec2(p.x * 0.07, p.y * 1.9));
        float m = (grain - 0.5) * 0.17 + (fiber - 0.5) * 0.07;
        c = clamp(c * (1.0 + m * u_fx.w) + m * u_fx.w * 0.22, 0.0, 1.0);
    }
    vec3 encoded = mix(1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, c * 12.92, lessThanEqual(c, vec3(0.0031308)));
    fragColor = vec4(encoded, 1.0);
}
`;
    }

    static range(value, min, max, name) {
        if (!Number.isFinite(value) || value < min || value > max) {
            throw new RangeError(name + ' is out of range');
        }
        return value;
    }
}

const QUAD = Float32Array.of(0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 1);
const VERTEX = `#version 300 es
precision highp float;
in vec2 a_corner;
out vec2 v_uv;
void main() {
    v_uv = a_corner;
    gl_Position = vec4(a_corner * 2.0 - 1.0, 0.0, 1.0);
}
`;
const PREFILTER = `#version 300 es
precision highp float;
uniform highp sampler2D u_scene;
uniform vec2 u_footprint;
uniform float u_threshold;
uniform float u_knee;
in vec2 v_uv;
out vec4 fragColor;
vec3 bright(vec2 uv) {
    vec3 c = clamp(texture(u_scene, uv).rgb, 0.0, 65504.0);
    float b = max(max(c.r, c.g), c.b);
    float soft = clamp(b - u_threshold + u_knee, 0.0, 2.0 * u_knee);
    soft = soft * soft / max(4.0 * u_knee, 0.00001);
    return c * clamp(max(b - u_threshold, soft) / max(b, 0.00001), 0.0, 1.0);
}
void main() {
    vec2 d = u_footprint * 0.25;
    vec3 c = bright(v_uv - d) + bright(v_uv + d);
    c += bright(v_uv + vec2(d.x, -d.y)) + bright(v_uv + vec2(-d.x, d.y));
    fragColor = vec4(c * 0.25, 1.0);
}
`;
const BLUR = `#version 300 es
precision highp float;
uniform highp sampler2D u_scene;
uniform vec2 u_step;
in vec2 v_uv;
out vec4 fragColor;
// Nine-tap separable Gaussian approximated with five bilinear samples per pass.
void main() {
    vec3 c = texture(u_scene, v_uv).rgb * 0.227027027;
    c += (texture(u_scene, v_uv + u_step * 1.384615385).rgb
        + texture(u_scene, v_uv - u_step * 1.384615385).rgb) * 0.316216216;
    c += (texture(u_scene, v_uv + u_step * 3.230769231).rgb
        + texture(u_scene, v_uv - u_step * 3.230769231).rgb) * 0.070270270;
    fragColor = vec4(c, 1.0);
}
`;

const TONES = Object.freeze({ none: 0, reinhard: 1, filmic: 2 });

/** Reusable scene target and HDR presentation. No work is added to a game that does not instantiate this class. */
export class PostProcess2D {
    /**
     * @param {object} device Caller-owned WebGLDevice.
     * @param {object} options
     * @param {number} options.width Scene target width in pixels.
     * @param {number} options.height Scene target height in pixels.
     * @param {boolean} [options.depth=false] Scene-only depth attachment; caller clears depth explicitly.
     * @param {boolean} [options.stencil=false] Scene-only stencil attachment.
     * @param {boolean} [options.hdr=false] RGBA16F, 8B/pixel vs RGBA8 4B/pixel. 1080p: 15.82 vs 7.91MiB.
     * @param {number} [options.bloomScale=0] 0, 0.25 or 0.5; HDR only. Allocates two scaled RGBA16F targets.
     * PERF: at 1080p quarter resolution costs 1.98MiB, half resolution 7.91MiB (both targets together).
     * All shaders, buffers and targets are created here, outside gameplay. Changing settings never recompiles.
     */
    constructor(device, { width, height, hdr = false, bloomScale = 0, depth = false, stencil = false } = {}) {
        if (!device?.createRenderTarget || device.state !== 'ready' || device.active) {
            throw new TypeError('A ready WebGLDevice outside a frame is required');
        }
        if (typeof hdr !== 'boolean' || ![0, 0.25, 0.5].includes(bloomScale) || (bloomScale > 0 && !hdr)) {
            throw new RangeError('Bloom requires HDR and scale 0.25 or 0.5; use 0 to disable');
        }
        if (typeof depth !== 'boolean' || typeof stencil !== 'boolean') {
            throw new TypeError('depth and stencil must be boolean');
        }
        if (hdr && !device.halfFloatRenderTargetsSupported) {
            throw new Error('HDR requires RGBA16F render target support');
        }
        if (bloomScale && device.maxTextures < 2) {
            throw new Error('Bloom resolve requires two texture units');
        }
        this.device = device;
        this.hdr = hdr;
        this.bloomScale = bloomScale;
        this.target = null;
        this.bloomA = null;
        this.bloomB = null;
        this.buffer = null;
        this.pipelines = [];
        this.disposed = false;
        try {
            this.target = device.createRenderTarget(width, height, {
                format: hdr ? 'rgba16f' : 'rgba',
                depth,
                stencil,
            });
            this.buffer = device.createVertexBuffer({ capacityBytes: QUAD.byteLength });
            device.uploadVertices(this.buffer, QUAD);
            this.texel = [1 / width, 1 / height];
            this.grainSeed = 0;
            this.resolveCommand = this._command(
                PostProcess2d.resolveFragment(false),
                {
                    u_scene: '1i',
                    u_exposure: '1f',
                    u_tone: '1i',
                    u_texel: '2fv',
                    u_grade: '4fv',
                    u_fx: '4fv',
                    u_paperScale: '1f',
                },
                [this.target],
                {
                    u_scene: 0,
                    u_exposure: 1,
                    u_tone: 0,
                    u_texel: this.texel,
                    u_grade: [1, 1, 0, 0],
                    u_fx: [0, 0, 0, 0],
                    u_paperScale: 1,
                },
            );
            if (bloomScale) {
                const W = Math.max(1, Math.ceil(width * bloomScale)),
                    H = Math.max(1, Math.ceil(height * bloomScale));
                this.bloomA = device.createRenderTarget(W, H, { format: 'rgba16f' });
                this.bloomB = device.createRenderTarget(W, H, { format: 'rgba16f' });
                this.prefilter = this._command(
                    PREFILTER,
                    { u_scene: '1i', u_footprint: '2f', u_threshold: '1f', u_knee: '1f' },
                    [this.target],
                    { u_scene: 0, u_footprint: [1 / W, 1 / H], u_threshold: 1, u_knee: 0.5 },
                );
                this.blur = this._command(BLUR, { u_scene: '1i', u_step: '2f' }, [this.bloomA], {
                    u_scene: 0,
                    u_step: [1 / W, 0],
                });
                this.horizontal = [1 / W, 0];
                this.vertical = [0, 1 / H];
                this.bloomCommand = this._command(
                    PostProcess2d.resolveFragment(true),
                    {
                        u_scene: '1i',
                        u_exposure: '1f',
                        u_tone: '1i',
                        u_texel: '2fv',
                        u_grade: '4fv',
                        u_fx: '4fv',
                        u_paperScale: '1f',
                        u_bloom: '1i',
                        u_bloomIntensity: '1f',
                    },
                    [this.target, this.bloomA],
                    {
                        u_scene: 0,
                        u_exposure: 1,
                        u_tone: 0,
                        u_texel: this.texel,
                        u_grade: [1, 1, 0, 0],
                        u_fx: [0, 0, 0, 0],
                        u_paperScale: 1,
                        u_bloom: 1,
                        u_bloomIntensity: 0,
                    },
                );
            }
        } catch (error) {
            this.dispose();
            throw error;
        }
        this.restoreCount = device.stats.restores;
    }

    _command(fragment, uniforms, textures, values) {
        const PIPELINE = this.device.createPipeline({
            vertex: VERTEX,
            fragment,
            stride: 8,
            attributes: [{ name: 'a_corner', size: 2, offset: 0 }],
            uniforms,
        });
        this.pipelines.push(PIPELINE);
        return { pipeline: PIPELINE, buffer: this.buffer, count: 6, uniforms: values, textures, blend: false };
    }

    _pass(target, command) {
        this.device.bindRenderTarget(target);
        try {
            this.device.draw(command);
        } finally {
            this.device.unbindRenderTarget(target);
        }
    }

    /**
     * Resolve the already-rendered opaque scene to the default framebuffer, then draw unlit UI.
     * Caller must unbind the scene and flush scene-specific work first. Exposure is a linear multiplier.
     * Bloom threshold/knee apply before exposure. Intensity=0 skips all three bloom passes and its sample.
     * Grading options are display-referred and default to neutral: vignette 0..1 darkens corners,
     * chromaticAberration is a radial pixel offset at the screen edge (raise briefly on hit, else 0),
     * saturation/contrast are multipliers around 1, splitTone 0..1 tints shadows cool and highlights
     * warm, grain 0..1 adds animated hash noise, paperTexture 0..1 adds a static
     * screen-space paper overlay (opt-in only; every preset keeps it 0, and 0 skips
     * the branch so it costs no pass and no sample). paperScale multiplies the
     * pattern frequency in backing pixels; pass 1/dpr to keep a constant CSS size.
     * A quality preset object from
     * resolveVisualFloorPreset can be passed directly; unknown keys are ignored.
     * PERF: always one full-resolution sRGB pass; optional bloom adds exactly 3 scaled draws
     * (4 + 5 + 5 samples per scaled pixel), plus one bloom sample per output pixel.
     * Grading adds no pass; chromaticAberration > 0 raises scene samples from 1 to 3 for that frame.
     * Cost is independent of sprite/light counts; actual GPU time depends on resolution/device.
     */
    resolve({
        exposure = 1,
        toneMapping = 'none',
        bloomIntensity = 0,
        bloomThreshold = 1,
        bloomKnee = 0.5,
        vignette = 0,
        chromaticAberration = 0,
        saturation = 1,
        contrast = 1,
        splitTone = 0,
        grain = 0,
        paperTexture = 0,
        paperScale = 1,
    } = {}) {
        const DEVICE = this.device;
        if (this.disposed || DEVICE.state !== 'ready' || !DEVICE.active || DEVICE.activeRenderTarget) {
            throw new Error('Resolve requires a live active frame with the default framebuffer bound');
        }
        if (!DEVICE.isRenderTargetAvailable(this.target)) {
            throw new Error('Scene target is unavailable');
        }
        if (!Object.hasOwn(TONES, toneMapping)) {
            throw new TypeError('Unknown tone mapping mode');
        }
        PostProcess2d.range(exposure, 0, 16, 'exposure');
        PostProcess2d.range(bloomIntensity, 0, 16, 'bloomIntensity');
        PostProcess2d.range(bloomThreshold, 0, 65504, 'bloomThreshold');
        PostProcess2d.range(bloomKnee, 0, 65504, 'bloomKnee');
        PostProcess2d.range(vignette, 0, 1, 'vignette');
        PostProcess2d.range(chromaticAberration, 0, 64, 'chromaticAberration');
        PostProcess2d.range(saturation, 0, 4, 'saturation');
        PostProcess2d.range(contrast, 0, 4, 'contrast');
        PostProcess2d.range(splitTone, 0, 1, 'splitTone');
        PostProcess2d.range(grain, 0, 1, 'grain');
        PostProcess2d.range(paperTexture, 0, 1, 'paperTexture');
        PostProcess2d.range(paperScale, 0.05, 8, 'paperScale');
        if (
            bloomIntensity > 0 &&
            (!this.bloomA ||
                !this.bloomB ||
                !DEVICE.isRenderTargetAvailable(this.bloomA) ||
                !DEVICE.isRenderTargetAvailable(this.bloomB))
        ) {
            throw new Error('Bloom targets must be available and prepared before the frame');
        }
        DEVICE.flushBatchers('postProcessResolve');
        if (this.restoreCount !== DEVICE.stats.restores) {
            DEVICE.uploadVertices(this.buffer, QUAD);
            this.restoreCount = DEVICE.stats.restores;
        }
        let command = this.resolveCommand;
        if (bloomIntensity > 0) {
            this.prefilter.uniforms.u_threshold = bloomThreshold;
            this.prefilter.uniforms.u_knee = bloomKnee;
            this._pass(this.bloomA, this.prefilter);
            this.blur.textures[0] = this.bloomA;
            this.blur.uniforms.u_step = this.horizontal;
            this._pass(this.bloomB, this.blur);
            this.blur.textures[0] = this.bloomB;
            this.blur.uniforms.u_step = this.vertical;
            this._pass(this.bloomA, this.blur);
            command = this.bloomCommand;
            command.uniforms.u_bloomIntensity = bloomIntensity;
        }
        command.uniforms.u_exposure = exposure;
        command.uniforms.u_tone = TONES[toneMapping];
        const GRADE = command.uniforms.u_grade,
            FX = command.uniforms.u_fx;
        GRADE[0] = saturation;
        GRADE[1] = contrast;
        GRADE[2] = splitTone;
        GRADE[3] = vignette;
        FX[0] = chromaticAberration;
        FX[1] = grain;
        FX[3] = paperTexture;
        command.uniforms.u_paperScale = paperScale;
        if (grain > 0) {
            // Advance only while grain is visible so a static scene does not shimmer when it is off.
            this.grainSeed = (this.grainSeed + 1) % 1024;
            FX[2] = this.grainSeed;
        }
        DEVICE.draw(command);
        return bloomIntensity > 0 ? 4 : 1;
    }

    dispose() {
        if (this.disposed) {
            return;
        }
        if (this.device.active) {
            throw new Error('Dispose post processing outside a frame');
        }
        this.disposed = true;
        for (const TARGET of [this.target, this.bloomA, this.bloomB]) {
            if (TARGET) {
                this.device.deleteRenderTarget(TARGET);
            }
        }
        for (const PIPELINE of this.pipelines) {
            this.device.deletePipeline(PIPELINE);
        }
        if (this.buffer) {
            this.device.deleteVertexBuffer(this.buffer);
        }
    }
}
