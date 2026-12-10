// The caller supplies a world-to-clip projection; all lighting is in world XY with +Z towards the viewer.
// The shader writes linear, premultiplied radiance. Presentation encoding is a separate pass.
import { POSE_PROGRAM_FUNCTIONS } from './pose-shader.js';

export function pbr2dVertex(posed = false) {
    return `#version 300 es
precision highp float;
in vec2 a_corner;
in vec4 i_axes;
in vec4 i_origin;
in vec4 i_albedo;
in vec4 i_normal;
in vec4 i_ormh;
in vec4 i_emissive;
in vec4 i_layers;
in vec4 i_color;
in vec4 i_pbr;
in vec4 i_emission;
${posed ? 'in vec4 i_localRect; in vec2 i_poseRef;' : ''}
uniform mat3 u_projection;
out vec2 v_corner;
out vec3 v_world;
flat out vec4 v_normalBasis;
flat out vec4 v_albedo;
flat out vec4 v_normal;
flat out vec4 v_ormh;
flat out vec4 v_emissive;
flat out vec4 v_layers;
flat out vec4 v_color;
flat out vec4 v_pbr;
flat out vec4 v_emission;
${posed ? POSE_PROGRAM_FUNCTIONS : ''}
void main() {
    mat2 axes = mat2(i_axes.xy, i_axes.zw);
    vec2 origin = i_origin.xy;
    float opacity = i_origin.w;
    ${posed ? POSED_TRANSFORM : ''}
    vec2 world = axes * a_corner + origin;
    vec3 clip = u_projection * vec3(world, 1.0);
    gl_Position = vec4(clip.xy, 0.0, clip.z);
    v_world = vec3(world, i_origin.z);
    v_corner = a_corner;
    // Inverse transpose of the sprite's linear transform. Geometric-mean Z scale cancels uniform scale.
    float det = determinant(axes);
    v_normalBasis = abs(det) > 0.00000001
        ? vec4(axes[1].y, -axes[1].x, -axes[0].y, axes[0].x) * (sqrt(abs(det)) / det)
        : vec4(1.0, 0.0, 0.0, 1.0);
    v_albedo = i_albedo;
    v_normal = i_normal;
    v_ormh = i_ormh;
    v_emissive = i_emissive;
    v_layers = i_layers;
    v_color = vec4(i_color.rgb, i_color.a * opacity);
    v_pbr = i_pbr;
    v_emission = i_emission;
}
`;
}

const POSED_TRANSFORM = `
// PERF: reuse the existing GPU keyframe evaluator, no CPU pose matrix upload per part.
// Static sprites in the same draw skip the evaluator. Animated singular/hidden parts are transparent.
if (i_poseRef.x >= 0.0) {
    vec4 row0;
    vec4 row1;
    vec4 pose;
    poseEval(int(i_poseRef.y), int(i_poseRef.x), row0, row1, pose);
    mat2 local = mat2(vec2(row0.x, row1.x), vec2(row0.y, row1.y));
    origin += axes * (local * i_localRect.xy + vec2(row0.z, row1.z));
    axes = axes * local * mat2(i_localRect.z, 0.0, 0.0, i_localRect.w);
    opacity *= pose.z;
    if (abs(determinant(axes)) <= 0.00000001) opacity = 0.0;
}
`;

// #define is bounded at pipeline creation, never a new shader variant per material or per light count.
export function pbr2dFragment(maxLights) {
    return `#version 300 es
precision highp float;
precision highp sampler2DArray;
#define MAX_LIGHTS ${maxLights}
const float PI = 3.141592653589793;
uniform sampler2DArray u_colors;
uniform sampler2DArray u_data;
uniform vec2 u_colorTexel;
uniform vec2 u_dataTexel;
uniform vec3 u_ambient;
uniform int u_lightCount;
uniform vec4 u_lightPositionRadius[MAX_LIGHTS];
uniform vec4 u_lightColorType[MAX_LIGHTS];
in vec2 v_corner;
in vec3 v_world;
flat in vec4 v_normalBasis;
flat in vec4 v_albedo;
flat in vec4 v_normal;
flat in vec4 v_ormh;
flat in vec4 v_emissive;
flat in vec4 v_layers;
flat in vec4 v_color;
flat in vec4 v_pbr;
flat in vec4 v_emission;
out vec4 fragColor;

vec3 atlasUV(vec4 rect, float layer, vec2 texel) {
    // Clamp within the selected sprite-sheet frame, including bilinear samples at its edges.
    vec2 margin = texel * 0.5;
    return vec3(clamp(rect.xy + rect.zw * v_corner, rect.xy + margin, rect.xy + rect.zw - margin), layer);
}
float geometryTerm(float cosine, float k) {
    return cosine / max(cosine * (1.0 - k) + k, 0.0001);
}
vec3 fresnel(float cosine, vec3 f0) {
    return f0 + (1.0 - f0) * pow(1.0 - cosine, 5.0);
}
void main() {
    // PERF: one mandatory texture read; reject transparent pixels before optional maps and the light loop.
    vec4 sampleColor = texture(u_colors, atlasUV(v_albedo, v_layers.x, u_colorTexel));
    float opacity = sampleColor.a * v_color.a;
    if (opacity <= 0.0) discard;
    // Albedo is premultiplied in linear space BEFORE being encoded for the sRGB texture.
    vec3 base = sampleColor.rgb / max(sampleColor.a, 0.00001) * v_color.rgb;
    vec3 n = vec3(0.0, 0.0, 1.0);
    if (v_layers.y >= 0.0) {
        vec3 local = texture(u_data, atlasUV(v_normal, v_layers.y, u_dataTexel)).rgb * 2.0 - 1.0;
        // Normal maps use +Y up; the authored sprite and world coordinate axes use +Y down.
        vec2 xy = mat2(v_normalBasis.xy, v_normalBasis.zw) * vec2(local.x, -local.y);
        n = normalize(vec3(xy * v_pbr.x, max(local.z, 0.001)));
    }
    vec3 orm = vec3(1.0);
    if (v_layers.z >= 0.0) {
        orm = texture(u_data, atlasUV(v_ormh, v_layers.z, u_dataTexel)).rgb;
    }
    float ao = mix(1.0, orm.r, v_pbr.y);
    float roughness = clamp(orm.g * v_pbr.z, 0.045, 1.0);
    float metal = clamp(orm.b * v_pbr.w, 0.0, 1.0);
    vec3 f0 = mix(vec3(0.04), base, metal);
    vec3 radiance = u_ambient * base * ao * (1.0 - metal);
    const vec3 view = vec3(0.0, 0.0, 1.0);
    float nv = max(dot(n, view), 0.0001);
    float a = roughness * roughness;
    float a2 = a * a;
    float k = (roughness + 1.0) * (roughness + 1.0) * 0.125;
    // PERF: at most L iterations per surviving fragment, no per-light draw. Out-of-radius point lights
    // skip BRDF but still incur the distance check. Directional lights cover all surviving fragments.
    // More overlapping sprites amplify fragment work even if draw count remains constant.
    for (int i = 0; i < MAX_LIGHTS; ++i) {
        if (i >= u_lightCount) break;
        vec4 pr = u_lightPositionRadius[i];
        vec4 ct = u_lightColorType[i];
        vec3 direction = pr.xyz;
        float attenuation = 1.0;
        if (ct.w < 0.5) {
            direction -= v_world;
            float distanceToLight = length(direction);
            if (distanceToLight >= pr.w) continue;
            attenuation = 1.0 - smoothstep(0.0, pr.w, distanceToLight);
        }
        float len2 = dot(direction, direction);
        if (len2 < 0.0000001) continue;
        vec3 l = direction * inversesqrt(len2);
        float nl = max(dot(n, l), 0.0);
        if (nl <= 0.0) continue;
        vec3 hv = l + view;
        float h2 = dot(hv, hv);
        if (h2 < 0.0000001) continue;
        vec3 h = hv * inversesqrt(h2);
        float nh = max(dot(n, h), 0.0);
        float vh = clamp(dot(view, h), 0.0, 1.0);
        vec3 f = fresnel(vh, f0);
        float d = nh * nh * (a2 - 1.0) + 1.0;
        float distribution = a2 / max(PI * d * d, 0.00000001);
        float visibility = geometryTerm(nv, k) * geometryTerm(nl, k);
        vec3 specular = distribution * visibility * f / max(4.0 * nv * nl, 0.0001);
        vec3 diffuse = (1.0 - f) * (1.0 - metal) * base / PI;
        radiance += (diffuse + specular) * ct.rgb * (nl * attenuation);
    }
    // PERF: independent emissive is at most one texture read; it never adds light iterations or a bloom pass.
    vec3 emission = v_emission.rgb;
    if (v_layers.w >= 0.0) {
        emission *= texture(u_colors, atlasUV(v_emissive, v_layers.w, u_colorTexel)).rgb;
    }
    // Keep HDR radiance representable in a half-float target before premultiplying.
    fragColor = vec4(min(radiance + emission * v_emission.a, vec3(65504.0)) * opacity, opacity);
}
`;
}
