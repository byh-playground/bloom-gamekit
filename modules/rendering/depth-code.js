// Shared numeric depth convention for RGBA8 surface depth and coplanar decals.
// Every 24-bit integer is exactly representable in Float32; no world-space
// offset or epsilon is added to either the encoded surface or the decal.
export const DEPTH_CODE_MAX = 0xffffff;
export class DepthCode {
    static fromWindow(depth) {
        if (!Number.isFinite(depth) || depth < 0 || depth > 1) {
            throw new RangeError('Window depth must be in [0,1]');
        }
        return Math.round(depth * DEPTH_CODE_MAX);
    }
    static rawFromClip(depth) {
        if (!Number.isFinite(depth) || depth < -1 || depth > 1) {
            throw new RangeError('Clip depth must be in [-1,1]');
        }
        return ((depth + 1) / 2) * DEPTH_CODE_MAX;
    }
    static fromClip(depth) {
        return Math.round(DepthCode.rawFromClip(depth));
    }
}

// The same framebuffer-space sample coordinates in both shaders. Bounds are
// half-open integer texel coordinates; no clamp into another atlas region.
export const DEPTH_SAMPLE_GLSL = `float receiverDepth(highp sampler2DArray source, vec4 transform, vec4 bounds, float layer) {
    vec2 samplePoint = floor(gl_FragCoord.xy * transform.xy + transform.zw);
    if (!all(greaterThanEqual(samplePoint, bounds.xy)) || !all(lessThan(samplePoint, bounds.zw))) discard;
    ivec2 cell = ivec2(samplePoint);
    vec4 packedSample = texelFetch(source, ivec3(cell,int(layer)), 0);
    if (packedSample.a < 1.0) discard;
    return dot(floor(packedSample.rgb*255.0+0.5),vec3(65536.0,256.0,1.0)) / 16777215.0;
}`;
export class DepthSample {
    static validate(sample, texture) {
        if (
            !sample ||
            !texture ||
            sample.transform?.length !== 4 ||
            sample.bounds?.length !== 4 ||
            Math.fround(sample.transform[0]) === 0 ||
            Math.fround(sample.transform[1]) === 0 ||
            sample.bounds[0] < 0 ||
            sample.bounds[1] < 0 ||
            sample.bounds[2] > texture.width ||
            sample.bounds[3] > texture.height ||
            sample.bounds[0] >= sample.bounds[2] ||
            sample.bounds[1] >= sample.bounds[3] ||
            !Number.isInteger(sample.layer) ||
            sample.layer < 0 ||
            sample.layer >= texture.layers
        ) {
            throw new RangeError('Invalid framebuffer depth sample region');
        }
        for (let i = 0; i < 4; i++) {
            if (!Number.isFinite(Math.fround(sample.transform[i])) || !Number.isSafeInteger(sample.bounds[i])) {
                throw new RangeError('Invalid framebuffer depth sample coordinate');
            }
        }
    }
}
