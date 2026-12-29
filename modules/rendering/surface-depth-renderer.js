import { DepthCode, DEPTH_CODE_MAX, DEPTH_SAMPLE_GLSL, DepthSample } from './depth-code.js';

// Opt-in true per-fragment depth for a textured world surface. The consumer
// owns all world geometry, camera mapping, transparent ordering and aperture.
const SURFACE_VERTEX = `#version 300 es
precision highp float;
in vec2 a_position;
in vec2 a_colorUV;
in vec2 a_depthUV;
in vec2 a_layers;
uniform mat3 u_projection;
out highp vec2 v_position;
out highp vec2 v_colorUV;
out highp vec2 v_depthUV;
flat out highp vec2 v_layers;
void main(){
    vec3 p=u_projection*vec3(a_position,1.0);
    gl_Position=vec4(p.xy,0.0,1.0);
    v_position=a_position;v_colorUV=a_colorUV;v_depthUV=a_depthUV;v_layers=a_layers;
}`;

const SURFACE_FRAGMENT = `#version 300 es
precision highp float;
uniform highp sampler2DArray u_color;
uniform highp sampler2DArray u_depth;
uniform float u_opacity;
uniform int u_opaque;
uniform vec4 u_aperture;
uniform vec2 u_cut;
uniform vec4 u_sampleTransform;
uniform vec4 u_sampleBounds;
uniform int u_mapped;
in highp vec2 v_position;
in highp vec2 v_colorUV;
in highp vec2 v_depthUV;
flat in highp vec2 v_layers;
out vec4 fragColor;
${DEPTH_SAMPLE_GLSL}
void main(){
    ivec3 size=textureSize(u_depth,0);
    ivec2 cell=clamp(ivec2(floor(v_depthUV*vec2(size.xy))),ivec2(0),size.xy-1);
    float depth;
    if(u_mapped==1) depth=receiverDepth(u_depth,u_sampleTransform,u_sampleBounds,v_layers.y);
    else {
      vec4 packedDepth=texelFetch(u_depth,ivec3(cell,int(v_layers.y)),0);
      if(packedDepth.a<1.0)discard;
      vec3 bytes=floor(packedDepth.rgb*255.0+0.5);
      depth=dot(bytes,vec3(65536.0,256.0,1.0))/${DEPTH_CODE_MAX}.0;
    }
    float opacity=u_opacity;
    if(u_cut.y<1.0&&depth<u_cut.x){
        vec2 delta=(v_position-u_aperture.xy)/u_aperture.zw;
        if(dot(delta,delta)<1.0)opacity*=u_cut.y;
    }
    vec4 ink=texture(u_color,vec3(v_colorUV,v_layers.x))*opacity;
    if(ink.a<=0.0)discard;
    bool opaque=ink.a>=1.0;
    if(opaque!=(u_opaque==1))discard;
    gl_FragDepth=depth;
    fragColor=ink;
}`;

// Optional true framebuffer-local alpha coverage. This variant does not
// change the existing ellipse or unmasked shader and binds one extra sampler.
const MASK_FRAGMENT = SURFACE_FRAGMENT.replace(
    'uniform vec2 u_cut;',
    'uniform vec2 u_cut;\nuniform sampler2D u_mask;\nuniform vec4 u_maskRect;',
).replace(
    'vec2 delta=(v_position-u_aperture.xy)/u_aperture.zw;\n        if(dot(delta,delta)<1.0)opacity*=u_cut.y;',
    'vec2 local=floor(gl_FragCoord.xy-u_maskRect.xy);\n        if(all(greaterThanEqual(local,vec2(0.0)))&&all(lessThan(local,u_maskRect.zw))){\n            float coverage=clamp(texelFetch(u_mask,ivec2(local),0).a,0.0,1.0);\n            opacity*=mix(1.0,u_cut.y,coverage);\n        }',
);
const STRIDE = 8;
const OPAQUE_DEPTH = Object.freeze({ test: true, write: true, func: 'lequal' });
const TRANSLUCENT_DEPTH = Object.freeze({ test: true, write: false, func: 'lequal' });

/**
 * Draws a caller-owned premultiplied image array with a corresponding raw
 * RGB24 window-depth array. A depth texel alpha byte of 255 marks real surface
 * coverage. Texture coordinates and layers are independent, so existing
 * image atlases may be reused. Both arrays remain caller-owned.
 */
export class SurfaceDepthRenderer {
    constructor(device, { capacityVertices, apertureMask = false } = {}) {
        if (!device || device.state !== 'ready' || device.active || device.maxTextures < 2) {
            throw new TypeError('A ready device with two texture units outside a frame is required');
        }
        if (!Number.isSafeInteger(capacityVertices) || capacityVertices < 3 || capacityVertices % 3 !== 0) {
            throw new RangeError('capacityVertices must be a positive multiple of three');
        }
        if (typeof apertureMask !== 'boolean' || (apertureMask && device.maxTextures < 3)) {
            throw new TypeError('Masked surface depth requires three texture units');
        }
        this.device = device;
        this.maskPipeline = null;
        this.capacityVertices = capacityVertices;
        this.pipeline = null;
        this.buffer = null;
        this.disposed = false;
        try {
            this.pipeline = device.createPipeline(SurfaceDepthRenderer.pipelineOptions(SURFACE_FRAGMENT, false));
            if (apertureMask) {
                this.maskPipeline = device.createPipeline(SurfaceDepthRenderer.pipelineOptions(MASK_FRAGMENT, true));
            }
            this.buffer = device.createVertexBuffer({ capacityBytes: capacityVertices * STRIDE * 4 });
        } catch (error) {
            this.dispose();
            throw error;
        }
        this.textures = [];
        this.uniforms = {
            u_projection: null,
            u_color: 0,
            u_depth: 1,
            u_opacity: 1,
            u_opaque: 1,
            u_aperture: new Float32Array([0, 0, 1, 1]),
            u_cut: new Float32Array([0, 1]),
            u_sampleTransform: new Float32Array(4),
            u_sampleBounds: new Float32Array(4),
            u_mapped: 0,
        };
        this.maskUniforms = this.maskPipeline ? { ...this.uniforms, u_mask: 2, u_maskRect: new Float32Array(4) } : null;
        this.command = {
            pipeline: this.pipeline,
            buffer: this.buffer,
            count: 0,
            uniforms: this.uniforms,
            textures: this.textures,
            blend: 'source-over',
            depth: OPAQUE_DEPTH,
            stencil: false,
        };
    }

    static pipelineOptions(fragment, mask) {
        return {
            vertex: SURFACE_VERTEX,
            fragment,
            stride: STRIDE * 4,
            attributes: [
                { name: 'a_position', size: 2, offset: 0 },
                { name: 'a_colorUV', size: 2, offset: 8 },
                { name: 'a_depthUV', size: 2, offset: 16 },
                { name: 'a_layers', size: 2, offset: 24 },
            ],
            uniforms: {
                u_projection: 'matrix3fv',
                u_color: '1i',
                u_depth: '1i',
                u_opacity: '1f',
                u_opaque: '1i',
                u_aperture: '4fv',
                u_cut: '2fv',
                u_sampleTransform: '4fv',
                u_sampleBounds: '4fv',
                u_mapped: '1i',
                ...(mask ? { u_mask: '1i', u_maskRect: '4fv' } : {}),
            },
        };
    }

    /** Encodes one valid normalized window depth [0,1] to four RGBA bytes. */
    static encodeDepth(depth, out, offset = 0) {
        if (
            !Number.isFinite(depth) ||
            depth < 0 ||
            depth > 1 ||
            !(out instanceof Uint8Array) ||
            !Number.isSafeInteger(offset) ||
            offset < 0 ||
            offset + 4 > out.length
        ) {
            throw new RangeError('Depth encoding requires [0,1] and four available Uint8 bytes');
        }
        const N = DepthCode.fromWindow(depth);
        out[offset] = N >>> 16;
        out[offset + 1] = (N >>> 8) & 255;
        out[offset + 2] = N & 255;
        out[offset + 3] = 255;
    }

    /** Draw one compatible triangle batch; flush other renderer owners first. */
    draw({
        vertices,
        projection,
        colorTexture,
        depthTexture,
        pass = 'opaque',
        opacity = 1,
        aperture = null,
        stencil = false,
        sample = null,
        mask = null,
    } = {}) {
        const DEVICE = this.device;
        if (this.disposed || DEVICE.state !== 'ready' || !DEVICE.active || !DEVICE.activeDepthAvailable) {
            throw new Error('Surface depth requires a live active depth-capable framebuffer');
        }
        if (
            !(vertices instanceof Float32Array) ||
            vertices.length % (STRIDE * 3) !== 0 ||
            vertices.length / STRIDE > this.capacityVertices
        ) {
            throw new RangeError('Surface triangles exceed the prepared Float32 vertex capacity');
        }
        if (!projection || projection.length !== 9 || !Array.from(projection).every(Number.isFinite)) {
            throw new TypeError('Surface projection must contain nine finite values');
        }
        if (
            colorTexture === depthTexture ||
            !DEVICE.isTextureArray(colorTexture, 'image') ||
            !DEVICE.isTextureArray(depthTexture, 'data')
        ) {
            throw new TypeError('Separate image and raw data texture arrays are required');
        }
        if ((pass !== 'opaque' && pass !== 'translucent') || !Number.isFinite(opacity) || opacity < 0 || opacity > 1) {
            throw new RangeError('Invalid surface alpha pass');
        }
        if (mask !== null && aperture !== null) {
            throw new TypeError('Choose ellipse or framebuffer mask, not both');
        }
        const U = mask === null ? this.uniforms : this.maskUniforms;
        if (mask !== null) {
            this.validateMask(mask, U);
        }
        U.u_mapped = Number(sample !== null);
        if (sample !== null) {
            DepthSample.validate(sample, depthTexture);
            U.u_sampleTransform.set(sample.transform);
            U.u_sampleBounds.set(sample.bounds);
        }
        U.u_cut[0] = 0;
        U.u_cut[1] = 1;
        if (mask !== null) {
            U.u_cut[0] = mask.depth;
            U.u_cut[1] = mask.opacity;
        }
        if (aperture !== null) {
            const { x: X, y: Y, radiusX: RX, radiusY: RY, depth: DEPTH, opacity: OPACITY } = aperture;
            if (
                ![X, Y, RX, RY, DEPTH, OPACITY].every(Number.isFinite) ||
                RX <= 0 ||
                RY <= 0 ||
                DEPTH < 0 ||
                DEPTH > 1 ||
                OPACITY < 0 ||
                OPACITY > 1
            ) {
                throw new RangeError('Invalid surface aperture');
            }
            U.u_aperture[0] = X;
            U.u_aperture[1] = Y;
            U.u_aperture[2] = RX;
            U.u_aperture[3] = RY;
            U.u_cut[0] = DEPTH;
            U.u_cut[1] = OPACITY;
        }
        // Validate the actual batches once, without building per-vertex objects.
        for (let at = 0; at < vertices.length; at += STRIDE) {
            for (let j = 0; j < STRIDE; j++) {
                if (!Number.isFinite(vertices[at + j])) {
                    throw new TypeError('Surface vertices must be finite');
                }
                if (j >= 2 && j < 6 && (vertices[at + j] < 0 || vertices[at + j] > 1)) {
                    throw new RangeError('Surface UV must be in [0,1]');
                }
            }
            const COLOR = vertices[at + 6],
                DEPTH = vertices[at + 7],
                START = at - (at % (STRIDE * 3));
            if (
                !Number.isInteger(COLOR) ||
                COLOR < 0 ||
                COLOR >= colorTexture.layers ||
                !Number.isInteger(DEPTH) ||
                DEPTH < 0 ||
                DEPTH >= depthTexture.layers ||
                COLOR !== vertices[START + 6] ||
                (sample !== null && DEPTH !== sample.layer) ||
                DEPTH !== vertices[START + 7]
            ) {
                throw new RangeError('Each triangle requires a single valid color and depth layer');
            }
        }
        if (!vertices.length) {
            return;
        }
        DEVICE.uploadVertices(this.buffer, vertices);
        U.u_projection = projection;
        U.u_opacity = opacity;
        U.u_opaque = Number(pass === 'opaque');
        this.textures.push(colorTexture, depthTexture);
        if (mask !== null) {
            this.textures.push(mask.texture);
        }
        this.command.pipeline = mask === null ? this.pipeline : this.maskPipeline;
        this.command.uniforms = U;
        this.command.count = vertices.length / STRIDE;
        this.command.depth = pass === 'opaque' ? OPAQUE_DEPTH : TRANSLUCENT_DEPTH;
        this.command.stencil = stencil;
        try {
            DEVICE.draw(this.command);
        } finally {
            this.textures.length = 0;
            U.u_projection = null;
            this.command.stencil = false;
        }
    }

    validateMask(mask, uniforms) {
        const DEVICE = this.device,
            TARGET = DEVICE.activeRenderTarget ?? DEVICE.canvas;
        if (
            !this.maskPipeline ||
            !uniforms ||
            !DEVICE.renderTargets.has(mask.texture) ||
            mask.texture === DEVICE.activeRenderTarget
        ) {
            throw new TypeError('Masked surface requires a separate live render target');
        }
        const { x: X, y: Y, width: WIDTH, height: HEIGHT, depth: DEPTH, opacity: OPACITY } = mask;
        if (
            !Number.isSafeInteger(X) ||
            !Number.isSafeInteger(Y) ||
            !Number.isSafeInteger(WIDTH) ||
            !Number.isSafeInteger(HEIGHT) ||
            X < 0 ||
            Y < 0 ||
            WIDTH < 1 ||
            HEIGHT < 1 ||
            WIDTH > mask.texture.width ||
            HEIGHT > mask.texture.height ||
            X + WIDTH > TARGET.width ||
            Y + HEIGHT > TARGET.height ||
            !Number.isFinite(DEPTH) ||
            DEPTH < 0 ||
            DEPTH > 1 ||
            !Number.isFinite(OPACITY) ||
            OPACITY < 0 ||
            OPACITY > 1
        ) {
            throw new RangeError('Invalid framebuffer aperture mask region');
        }
        uniforms.u_maskRect[0] = X;
        uniforms.u_maskRect[1] = Y;
        uniforms.u_maskRect[2] = WIDTH;
        uniforms.u_maskRect[3] = HEIGHT;
    }

    dispose() {
        if (this.disposed) {
            return;
        }
        if (this.device.active) {
            throw new Error('Dispose surface renderer outside a frame');
        }
        if (this.maskPipeline) {
            this.device.deletePipeline(this.maskPipeline);
        }
        if (this.pipeline) {
            this.device.deletePipeline(this.pipeline);
        }
        if (this.buffer) {
            this.device.deleteVertexBuffer(this.buffer);
        }
        this.disposed = true;
    }
}
