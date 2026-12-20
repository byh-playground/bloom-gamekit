// Full-screen shader passes over an opaque, linear 2D scene. UI is drawn after resolve.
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
function resolveFragment(bloom) {
    return `#version 300 es
precision highp float;
uniform highp sampler2D u_scene;
uniform float u_exposure;
uniform int u_tone;
${bloom ? 'uniform highp sampler2D u_bloom; uniform float u_bloomIntensity;' : ''}
in vec2 v_uv;
out vec4 fragColor;
void main() {
    vec3 c = clamp(texture(u_scene, v_uv).rgb, 0.0, 65504.0);
    ${bloom ? 'c += clamp(texture(u_bloom, v_uv).rgb, 0.0, 65504.0) * u_bloomIntensity;' : ''}
    c *= u_exposure;
    if (u_tone == 1) {
        c = c / (1.0 + c);
    } else if (u_tone == 2) {
        // ACES-style filmic fit (not the complete ACES color transform).
        c = (c * (2.51 * c + 0.03)) / (c * (2.43 * c + 0.59) + 0.14);
    }
    c = clamp(c, 0.0, 1.0);
    vec3 encoded = mix(1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, c * 12.92, lessThanEqual(c, vec3(0.0031308)));
    fragColor = vec4(encoded, 1.0);
}
`;
}

function range(value, min, max, name) {
    if (!Number.isFinite(value) || value < min || value > max) {
        throw new RangeError(name + ' is out of range');
    }
    return value;
}

const TONES = Object.freeze({ none: 0, reinhard: 1, filmic: 2 });

/** Reusable scene target and HDR presentation. No work is added to a game that does not instantiate this class. */
export class PostProcess2D {
    /**
     * @param {object} device Caller-owned WebGLDevice.
     * @param {object} options
     * @param {number} options.width Scene target width in pixels.
     * @param {number} options.height Scene target height in pixels.
     * @param {boolean} [options.hdr=false] RGBA16F, 8B/pixel vs RGBA8 4B/pixel. 1080p: 15.82 vs 7.91MiB.
     * @param {number} [options.bloomScale=0] 0, 0.25 or 0.5; HDR only. Allocates two scaled RGBA16F targets.
     * PERF: at 1080p quarter resolution costs 1.98MiB, half resolution 7.91MiB (both targets together).
     * All shaders, buffers and targets are created here, outside gameplay. Changing settings never recompiles.
     */
    constructor(device, { width, height, hdr = false, bloomScale = 0 } = {}) {
        if (!device?.createRenderTarget || device.state !== 'ready' || device.active) {
            throw new TypeError('A ready WebGLDevice outside a frame is required');
        }
        if (
            typeof hdr !== 'boolean' ||
            ![0, 0.25, 0.5].includes(bloomScale) ||
            (bloomScale > 0 && !hdr)
        ) {
            throw new RangeError('Bloom requires HDR and scale 0.25 or 0.5; use 0 to disable');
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
            });
            this.buffer = device.createVertexBuffer({ capacityBytes: QUAD.byteLength });
            device.uploadVertices(this.buffer, QUAD);
            this.resolveCommand = this._command(
                resolveFragment(false),
                { u_scene: '1i', u_exposure: '1f', u_tone: '1i' },
                [this.target],
                { u_scene: 0, u_exposure: 1, u_tone: 0 },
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
                    resolveFragment(true),
                    {
                        u_scene: '1i',
                        u_exposure: '1f',
                        u_tone: '1i',
                        u_bloom: '1i',
                        u_bloomIntensity: '1f',
                    },
                    [this.target, this.bloomA],
                    { u_scene: 0, u_exposure: 1, u_tone: 0, u_bloom: 1, u_bloomIntensity: 0 },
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
        return {
            pipeline: PIPELINE,
            buffer: this.buffer,
            count: 6,
            uniforms: values,
            textures,
            blend: false,
        };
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
     * PERF: always one full-resolution sRGB pass; optional bloom adds exactly 3 scaled draws
     * (4 + 5 + 5 samples per scaled pixel), plus one bloom sample per output pixel.
     * Cost is independent of sprite/light counts; actual GPU time depends on resolution/device.
     */
    resolve({
        exposure = 1,
        toneMapping = 'none',
        bloomIntensity = 0,
        bloomThreshold = 1,
        bloomKnee = 0.5,
    } = {}) {
        const DEVICE = this.device;
        if (
            this.disposed ||
            DEVICE.state !== 'ready' ||
            !DEVICE.active ||
            DEVICE.activeRenderTarget
        ) {
            throw new Error(
                'Resolve requires a live active frame with the default framebuffer bound',
            );
        }
        if (!DEVICE.isRenderTargetAvailable(this.target)) {
            throw new Error('Scene target is unavailable');
        }
        if (!Object.hasOwn(TONES, toneMapping)) {
            throw new TypeError('Unknown tone mapping mode');
        }
        range(exposure, 0, 16, 'exposure');
        range(bloomIntensity, 0, 16, 'bloomIntensity');
        range(bloomThreshold, 0, 65504, 'bloomThreshold');
        range(bloomKnee, 0, 65504, 'bloomKnee');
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
