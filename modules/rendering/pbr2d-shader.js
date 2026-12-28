// The caller supplies a world-to-clip projection; all lighting is in world XY with +Z towards the viewer.
// The shader writes linear, premultiplied radiance. Presentation encoding is a separate pass.
import { POSE_PROGRAM_FUNCTIONS } from './pose-shader.js';

class Pbr2dShader {
    static pbr2dVertex(posed = false, heightLighting = false, materialTable = false, canvasComposite = false) {
        return `#version 300 es
precision highp float;
${heightLighting ? '#define HEIGHT_LIGHTING 1' : ''}
${materialTable ? '#define MATERIAL_TABLE 1' : ''}
in vec2 a_corner;
in vec4 i_axes;
in vec4 i_origin;
#ifdef MATERIAL_TABLE
${TABLE_VERTEX_INPUTS}
#else
in vec4 i_albedo;
in vec4 i_normal;
in vec4 i_ormh;
in vec4 i_emissive;
in vec4 i_layers;
in vec4 i_color;
in vec4 i_pbr;
in vec4 i_emission;
#ifdef HEIGHT_LIGHTING
in vec2 i_relief;
#endif
#endif
#ifdef HEIGHT_LIGHTING
flat out vec3 v_relief;
#endif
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
    gl_Position = vec4(clip.xy, ${canvasComposite ? 'i_origin.z * clip.z' : '0.0'}, clip.z);
    v_world = vec3(world, ${canvasComposite ? '0.0' : 'i_origin.z'});
    v_corner = a_corner;
    // Inverse transpose of the sprite's linear transform. Geometric-mean Z scale cancels uniform scale.
    float det = determinant(axes);
    v_normalBasis = abs(det) > 0.00000001
        ? vec4(axes[1].y, -axes[1].x, -axes[0].y, axes[0].x) * (sqrt(abs(det)) / det)
        : vec4(1.0, 0.0, 0.0, 1.0);
    #ifdef MATERIAL_TABLE
    // PERF: at most 6 texelFetch per vertex (+1 for relief). No material read in the fragment loop.
    // Map origins are exact pixel coordinates; all maps share the same crop and dimensions.
    vec4 colorOrigins = materialAt(0);
    vec4 dataOrigins = materialAt(1);
    vec4 i_albedo = mapRect(colorOrigins.xy, u_colorTexel);
    vec4 i_emissive = mapRect(colorOrigins.zw, u_colorTexel);
    vec4 i_normal = mapRect(dataOrigins.xy, u_dataTexel);
    vec4 i_ormh = mapRect(dataOrigins.zw, u_dataTexel);
    vec4 i_layers = materialAt(2);
    vec4 i_color = materialAt(3);
    vec4 i_pbr = materialAt(4);
    vec4 i_emission = materialAt(5);
    i_emission.a *= i_materialRef.y;
    #ifdef HEIGHT_LIGHTING
    vec2 i_relief = materialAt(6).xy;
    #endif
    #endif
    #ifdef HEIGHT_LIGHTING
    v_relief = vec3(sqrt(abs(det)), i_relief);
    #endif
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

    // Dedicated heightfield vertex: no normal basis, normal/emission rectangles or BRDF data.
    static pbr2dWorldVertex(posed = false, materialTable = false) {
        return `#version 300 es
precision highp float;
${materialTable ? '#define MATERIAL_TABLE 1' : ''}
in vec2 a_corner;
in vec4 i_axes;
in vec4 i_origin;
#ifdef MATERIAL_TABLE
${TABLE_VERTEX_INPUTS}
#else
in vec4 i_albedo;
in vec4 i_ormh;
in vec4 i_caster;
#endif
${posed ? 'in vec4 i_localRect; in vec2 i_poseRef;' : ''}
uniform mat3 u_projection;
out vec2 v_corner;
out vec3 v_world;
flat out vec4 v_albedo;
flat out vec4 v_ormh;
flat out vec4 v_layers;
flat out vec4 v_color;
flat out vec3 v_relief;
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
    float size = sqrt(abs(determinant(axes)));
    #ifdef MATERIAL_TABLE
    // Five table texels: color origin, data origin, layers, alpha, height. Never read emission/BRDF.
    v_albedo = mapRect(materialAt(0).xy, u_colorTexel);
    v_ormh = mapRect(materialAt(1).zw, u_dataTexel);
    v_layers = materialAt(2);
    v_color = vec4(0.0, 0.0, 0.0, materialAt(3).a * opacity);
    v_relief = vec3(size, materialAt(6).x, 0.0);
    #else
    v_albedo = i_albedo;
    v_ormh = i_ormh;
    v_layers = vec4(i_caster.x, -1.0, i_caster.y, -1.0);
    v_color = vec4(0.0, 0.0, 0.0, i_caster.z * opacity);
    v_relief = vec3(size, i_caster.w, 0.0);
    #endif
}
`;
    }

    // #define is bounded at pipeline creation, never a new shader variant per material or per light count.
    static pbr2dFragment(
        maxLights,
        heightLighting = false,
        maxShadowSteps = 0,
        maxWorldSteps = 0,
        model = 'pbr',
        tiled = false,
        spotLights = false,
        environment = false,
        canvasComposite = false,
    ) {
        if (model === 'unlit') {
            return UNLIT_FRAGMENT;
        }
        return `#version 300 es
precision highp float;
precision highp sampler2DArray;
${model === 'lit' ? '#define SIMPLE_LIT 1' : ''}
${model === 'relief' ? '#define SPRITE_RELIEF 1' : ''}
${tiled ? '#define TILED_LIGHTS 1\nprecision highp int;' : ''}
${spotLights ? '#define SPOT_LIGHTS 1' : ''}
${environment ? '#define ENVIRONMENT_LIGHTING 1' : ''}
#define MAX_LIGHTS ${maxLights}
${heightLighting ? '#define HEIGHT_LIGHTING 1' : ''}
#define MAX_SHADOW_STEPS ${maxShadowSteps}
#define MAX_WORLD_STEPS ${maxWorldSteps}
const float PI = 3.141592653589793;
uniform sampler2DArray u_colors;
uniform sampler2DArray u_data;
uniform vec2 u_colorTexel;
uniform vec2 u_dataTexel;
uniform vec3 u_ambient;
${canvasComposite ? 'uniform float u_canvasAlphaCutoff;' : ''}
#ifdef ENVIRONMENT_LIGHTING
uniform vec4 u_envSharp;
uniform vec4 u_envBlur;
uniform vec3 u_envInfo; // intensity, sharp layer, blurred layer (-1 = diffuse fallback)
uniform vec3 u_envDiffuse;
#endif
uniform int u_lightCount;
uniform vec4 u_lightPositionRadius[MAX_LIGHTS];
uniform vec4 u_lightColorType[MAX_LIGHTS];
#ifdef SPOT_LIGHTS
uniform vec4 u_spotAxisOuter[MAX_LIGHTS];
uniform float u_spotInner[MAX_LIGHTS];
#endif
#ifdef TILED_LIGHTS
uniform highp sampler2D u_tileMasks;
uniform float u_tileSize;
uniform int u_useTiles;
// GLSL ES 300 bitwise ops only. Iterate set bits in source order without requiring findLSB extensions.
int firstTileLight(uint bits) {
    int index = 0;
    if ((bits & 65535u) == 0u) { bits >>= 16u; index += 16; }
    if ((bits & 255u) == 0u) { bits >>= 8u; index += 8; }
    if ((bits & 15u) == 0u) { bits >>= 4u; index += 4; }
    if ((bits & 3u) == 0u) { bits >>= 2u; index += 2; }
    if ((bits & 1u) == 0u) index += 1;
    return index;
}
#endif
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
#ifdef HEIGHT_LIGHTING
flat in vec3 v_relief;
uniform float u_heightStrength;
#endif
#if MAX_SHADOW_STEPS > 0
uniform int u_shadowSteps;
uniform float u_shadowBias;
#endif
#if MAX_WORLD_STEPS > 0
uniform highp sampler2D u_worldMap;
uniform vec4 u_worldBounds;
uniform vec4 u_worldSettings; // maxHeight, bias (world units), shadow strength, unused
uniform int u_worldSteps;
#endif
out vec4 fragColor;

vec3 atlasUVAt(vec4 rect, float layer, vec2 texel, vec2 corner) {
    // Clamp within the selected sprite-sheet frame, including bilinear samples at its edges.
    vec2 margin = texel * 0.5;
    return vec3(clamp(rect.xy + rect.zw * corner, rect.xy + margin, rect.xy + rect.zw - margin), layer);
}
vec3 atlasUV(vec4 rect, float layer, vec2 texel) {
    return atlasUVAt(rect, layer, texel, v_corner);
}
#ifndef SIMPLE_LIT
float geometryTerm(float cosine, float k) {
    return cosine / max(cosine * (1.0 - k) + k, 0.0001);
}
vec3 fresnel(float cosine, vec3 f0) {
    return f0 + (1.0 - f0) * pow(1.0 - cosine, 5.0);
}
#endif
#if MAX_SHADOW_STEPS > 0 || MAX_WORLD_STEPS > 0
float edgeTravel(float p, float speed) {
    if (abs(speed) < 0.000001) return 1e9;
    return ((speed > 0.0 ? 1.0 : 0.0) - p) / speed;
}
#endif
#if MAX_SHADOW_STEPS > 0
float reliefVisibility(float surfaceHeight, float reliefRatio, vec3 l, float lightTravel) {
    if (u_shadowSteps == 0 || reliefRatio <= 0.0 || v_relief.z <= 0.0 || v_relief.x <= 0.000001) return 1.0;
    // v_normalBasis = sqrt(abs(det(A))) * inverseTranspose(A).
    // Its transpose maps travel in geometric-mean sprite units back to local UV, even when mirrored or posed.
    vec2 uvRate = transpose(mat2(v_normalBasis.xy, v_normalBasis.zw)) * l.xy;
    if (dot(uvRate, uvRate) < 0.0000000001) return 1.0;
    float rise = l.z / reliefRatio;
    float limit = min(lightTravel / v_relief.x,
        min(edgeTravel(v_corner.x, uvRate.x), edgeTravel(v_corner.y, uvRate.y)));
    if (rise > 0.000001) limit = min(limit, (1.0 - surfaceHeight) / rise);
    if (limit <= 0.0) return 1.0;
    // PERF: at most shadowSteps additional ORMH reads per selected light; no extra draw or texture.
    // End at the frame edge, height ceiling or point light, so we never sample a neighboring atlas frame.
    float stepSize = limit / float(u_shadowSteps);
    for (int i = 0; i < MAX_SHADOW_STEPS; ++i) {
        if (i >= u_shadowSteps) break;
        float t = (float(i) + 0.5) * stepSize;
        vec2 corner = v_corner + uvRate * t;
        float blocker = textureLod(u_data, atlasUVAt(v_ormh, v_layers.z, u_dataTexel, corner), 0.0).a;
        // Zero is the base plane, including transparent padding. Only raised relief occludes this local ray.
        if (blocker > max(0.0, surfaceHeight + rise * t) + u_shadowBias) return 1.0 - v_relief.z;
    }
    return 1.0;
}
#endif
#if MAX_WORLD_STEPS > 0
float worldVisibility(vec3 surface, vec3 l, float lightTravel) {
    vec2 uv = (surface.xy - u_worldBounds.xy) / u_worldBounds.zw;
    uv.y = 1.0 - uv.y;
    if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) return 1.0;
    float maxHeight = u_worldSettings.x;
    float bias = max(u_worldSettings.y, maxHeight / 255.0);
    if (surface.z + bias >= maxHeight && l.z >= 0.0) return 1.0;
    vec2 rate = l.xy / u_worldBounds.zw;
    rate.y = -rate.y;
    float limit = min(lightTravel, min(edgeTravel(uv.x, rate.x), edgeTravel(uv.y, rate.y)));
    if (l.z > 0.000001) limit = min(limit, (maxHeight - surface.z) / l.z);
    if (limit <= 0.0) return 1.0;
    // PERF: fixed number of additional nearest reads, no per-light caster draw.
    // The map stores the highest surface at XY; it is not a multilayer/volume shadow map.
    float stepSize = limit / float(u_worldSteps);
    for (int i = 0; i < MAX_WORLD_STEPS; ++i) {
        if (i >= u_worldSteps) break;
        float t = (float(i) + 0.5) * stepSize;
        float blocker = textureLod(u_worldMap, clamp(uv + rate * t, 0.0, 1.0), 0.0).r;
        if (blocker > 0.0 && blocker * maxHeight > surface.z + l.z * t + bias) {
            return 1.0 - u_worldSettings.z;
        }
    }
    return 1.0;
}
#endif
void main() {
    // PERF: one mandatory texture read; reject transparent pixels before optional maps and the light loop.
    vec4 sampleColor = texture(u_colors, atlasUV(v_albedo, v_layers.x, u_colorTexel));
    float opacity = sampleColor.a * v_color.a;
    if (opacity <= 0.0${canvasComposite ? ' || opacity < u_canvasAlphaCutoff' : ''}) discard;
    // Albedo is premultiplied in linear space BEFORE being encoded for the sRGB texture.
    vec3 base = sampleColor.rgb / max(sampleColor.a, 0.00001) * v_color.rgb;
    vec3 n = vec3(0.0, 0.0, 1.0);
    if (v_layers.y >= 0.0) {
        vec3 local = texture(u_data, atlasUV(v_normal, v_layers.y, u_dataTexel)).rgb * 2.0 - 1.0;
        // Normal maps use +Y up; the authored sprite and world coordinate axes use +Y down.
        vec2 xy = mat2(v_normalBasis.xy, v_normalBasis.zw) * vec2(local.x, -local.y);
        n = normalize(vec3(xy * v_pbr.x, max(local.z, 0.001)));
    }
    vec3 surfacePosition = v_world;
    #ifdef HEIGHT_LIGHTING
    vec4 orm = vec4(1.0, 1.0, 1.0, 0.0);
    if (v_layers.z >= 0.0) {
        orm = texture(u_data, atlasUV(v_ormh, v_layers.z, u_dataTexel));
    }
    // Reuse ORM's alpha: adjust only the lighting position, not geometry, silhouette or depth order.
    float reliefRatio = v_relief.y * u_heightStrength;
    surfacePosition.z += orm.a * reliefRatio * v_relief.x;
    #else
    vec3 orm = vec3(1.0);
    if (v_layers.z >= 0.0) {
        orm = texture(u_data, atlasUV(v_ormh, v_layers.z, u_dataTexel)).rgb;
    }
    #endif
    float ao = mix(1.0, orm.r, v_pbr.y);
    float roughness = clamp(orm.g * v_pbr.z, 0.045, 1.0);
    float metal = clamp(orm.b * v_pbr.w, 0.0, 1.0);
    vec3 f0 = mix(vec3(0.04), base, metal);
    #ifdef SPRITE_RELIEF
    // Albedo anchors the painted color. AO adds detail instead of re-lighting its baked shadows.
    vec3 radiance = u_ambient * base * mix(1.0, ao, 0.22);
    #else
    vec3 radiance = u_ambient * base * ao * (1.0 - metal);
    #endif
    const vec3 view = vec3(0.0, 0.0, 1.0);
    #ifdef ENVIRONMENT_LIGHTING
    // PERF: fixed-view approximate IBL, one or two atlas reads once per pixel, independent of light count.
    if (u_envInfo.x > 0.0) {
        vec3 reflectedEnv = reflect(-view, n);
        float longitude = abs(reflectedEnv.x) + abs(reflectedEnv.z) > 0.00001
            ? atan(reflectedEnv.x, reflectedEnv.z) / (2.0 * PI) + 0.5 : 0.5;
        vec2 envUv = vec2(longitude, acos(clamp(-reflectedEnv.y, -1.0, 1.0)) / PI);
        vec3 blurredEnv = u_envDiffuse;
        if (u_envInfo.z >= 0.0) {
            blurredEnv = texture(u_colors, atlasUVAt(u_envBlur, u_envInfo.z, u_colorTexel, envUv)).rgb;
        }
        vec3 envSpec = blurredEnv;
        if (roughness < 1.0) {
            vec3 sharpEnv = texture(u_colors, atlasUVAt(u_envSharp, u_envInfo.y, u_colorTexel, envUv)).rgb;
            envSpec = mix(sharpEnv, blurredEnv, roughness * roughness);
        }
        float edge = 1.0 - max(dot(n, view), 0.0);
        float edge2 = edge * edge;
        vec3 fEnv = f0 + (max(vec3(1.0 - roughness), f0) - f0) * edge2 * edge2 * edge;
        vec3 envDiffuse = u_envDiffuse * base * (1.0 - metal) * (1.0 - fEnv);
        radiance += (envDiffuse + envSpec * fEnv) * (ao * u_envInfo.x);
    }
    #endif
    #ifdef SIMPLE_LIT
    // PERF: once per fragment, not per light. Fixed-view Phong approximation; no GGX/Smith/Fresnel.
    vec3 reflected = reflect(-view, n);
    vec3 diffuse = (1.0 - f0) * (1.0 - metal) * base / PI;
    vec3 specColor = f0 * mix(2.0, 0.25, roughness);
    #else
    float nv = max(dot(n, view), 0.0001);
    float a = roughness * roughness;
    float a2 = a * a;
    float k = (roughness + 1.0) * (roughness + 1.0) * 0.125;
    #endif
    // PERF: at most L iterations per surviving fragment, no per-light draw. Out-of-radius point lights
    // skip BRDF but still incur the distance check. Directional lights cover all surviving fragments.
    // More overlapping sprites amplify fragment work even if draw count remains constant.
    #ifdef TILED_LIGHTS
    uint bits = 0u;
    if (u_useTiles != 0) {
        vec2 maskPair = texelFetch(u_tileMasks, ivec2(gl_FragCoord.xy / u_tileSize), 0).rg;
        bits = uint(maskPair.x) | (uint(maskPair.y) << 16u);
    }
    #endif
    for (int stepIndex = 0; stepIndex < MAX_LIGHTS; ++stepIndex) {
        int i = stepIndex;
        #ifdef TILED_LIGHTS
        if (u_useTiles != 0) {
            if (bits == 0u) break;
            i = firstTileLight(bits);
            bits &= bits - 1u;
        }
        #endif
        if (i >= u_lightCount) break;
        vec4 pr = u_lightPositionRadius[i];
        vec4 ct = u_lightColorType[i];
        vec3 direction = pr.xyz;
        float attenuation = 1.0;
        #if MAX_SHADOW_STEPS > 0 || MAX_WORLD_STEPS > 0
        float lightTravel = 1e12;
        #endif
        #if MAX_SHADOW_STEPS > 0 || MAX_WORLD_STEPS > 0 || defined(SPOT_LIGHTS)
        if (mod(ct.w, 2.0) < 0.5) {
        #else
        if (ct.w < 0.5) {
        #endif
            direction -= surfacePosition;
            float distanceToLight = length(direction);
            #if MAX_SHADOW_STEPS > 0 || MAX_WORLD_STEPS > 0
            lightTravel = distanceToLight;
            #endif
            if (distanceToLight >= pr.w) continue;
            attenuation = 1.0 - smoothstep(0.0, pr.w, distanceToLight);
        }
        float len2 = dot(direction, direction);
        if (len2 < 0.0000001) continue;
        vec3 l = direction * inversesqrt(len2);
        #ifdef SPOT_LIGHTS
        // PERF: cone test before BRDF/shadow; no additional samples or passes.
        if (ct.w >= 8.0) {
            vec4 cone = u_spotAxisOuter[i];
            attenuation *= smoothstep(cone.w, u_spotInner[i], dot(-l, cone.xyz));
            if (attenuation <= 0.0) continue;
        }
        #endif
        float nl = max(dot(n, l), 0.0);
        if (nl <= 0.0) continue;
        #if MAX_WORLD_STEPS > 0
        bool useWorld = u_worldSteps > 0 && mod(floor(ct.w / 4.0), 2.0) > 0.5;
        if (useWorld) {
            attenuation *= worldVisibility(surfacePosition, l, lightTravel);
            if (attenuation <= 0.0) continue;
        }
        #endif
        #if MAX_SHADOW_STEPS > 0
        // World heightfield already includes local relief; never double-march a light.
        if (mod(floor(ct.w / 2.0), 2.0) > 0.5 && v_layers.z >= 0.0
            #if MAX_WORLD_STEPS > 0
            && !useWorld
            #endif
        ) {
            attenuation *= reliefVisibility(orm.a, reliefRatio, l, lightTravel);
            if (attenuation <= 0.0) continue;
        }
        #endif
        #ifdef SIMPLE_LIT
        // One dot + fixed squaring chain. Roughness broadens the lobe without pow or half-vector normalization.
        float peak = max(dot(reflected, l), 0.0);
        float peak2 = peak * peak;
        float peak4 = peak2 * peak2;
        float peak8 = peak4 * peak4;
        float peak16 = peak8 * peak8;
        float peak32 = peak16 * peak16;
        vec3 specular = specColor * mix(peak32, peak4, roughness);
        #else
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
        #endif
        #ifdef SPRITE_RELIEF
        // Quantize the directional response, never the albedo. The narrow top lobe
        // reveals small normal-map details without darkening the whole sprite.
        float midBand = smoothstep(0.25, 0.31, nl);
        float highBand = smoothstep(0.65, 0.73, nl);
        float detail = smoothstep(0.76, 0.98, nl);
        float relief = 0.13 * midBand + 0.23 * highBand + 0.08 * detail;
        float sheen = smoothstep(0.012, 0.055, specular.r) * 0.014;
        radiance += (base * relief * (1.0 - metal * 0.35) + sheen * sqrt(base)) * ct.rgb * attenuation;
        #else
        radiance += (diffuse + specular) * ct.rgb * (nl * attenuation);
        #endif
    }
    // PERF: independent emissive is at most one texture read; it never adds light iterations or a bloom pass.
    vec3 emission = v_emission.rgb;
    if (v_layers.w >= 0.0) {
        emission *= texture(u_colors, atlasUV(v_emissive, v_layers.w, u_colorTexel)).rgb;
    }
    // Keep HDR radiance representable in a half-float target before premultiplying.
    vec3 outputColor = min(radiance + emission * v_emission.a, vec3(65504.0));
    ${
        canvasComposite
            ? `outputColor = clamp(outputColor, 0.0, 1.0);
    outputColor = mix(outputColor * 12.92, 1.055 * pow(outputColor, vec3(1.0 / 2.4)) - 0.055,
                      step(vec3(0.0031308), outputColor));`
            : ''
    }
    fragColor = vec4(outputColor * opacity, opacity);
}
`;
    }
}
const PBR2D_VERTEX = Pbr2dShader.pbr2dVertex;
const PBR2D_WORLD_VERTEX = Pbr2dShader.pbr2dWorldVertex;
const PBR2D_FRAGMENT = Pbr2dShader.pbr2dFragment;
export { PBR2D_VERTEX as pbr2dVertex, PBR2D_WORLD_VERTEX as pbr2dWorldVertex, PBR2D_FRAGMENT as pbr2dFragment };
const TABLE_VERTEX_INPUTS = `
in vec4 i_crop;
in vec2 i_materialRef;
uniform highp sampler2D u_materialTable;
uniform vec2 u_colorTexel;
uniform vec2 u_dataTexel;
vec4 mapRect(vec2 origin, vec2 texel) {
    return vec4((origin + i_crop.xy) * texel, i_crop.zw * texel);
}
vec4 materialAt(int column) {
    return texelFetch(u_materialTable, ivec2(column, int(i_materialRef.x)), 0);
}
`;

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

// No normal/data/world sampler or light uniforms. Albedo is already linear-premultiplied.
const UNLIT_FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2DArray;
uniform sampler2DArray u_colors;
uniform vec2 u_colorTexel;
in vec2 v_corner;
flat in vec4 v_albedo;
flat in vec4 v_emissive;
flat in vec4 v_layers;
flat in vec4 v_color;
flat in vec4 v_emission;
out vec4 fragColor;
vec3 atlasUV(vec4 rect, float layer) {
    vec2 margin = u_colorTexel * 0.5;
    return vec3(clamp(rect.xy + rect.zw * v_corner, rect.xy + margin, rect.xy + rect.zw - margin), layer);
}
void main() {
    vec4 sampleColor = texture(u_colors, atlasUV(v_albedo, v_layers.x));
    float opacity = sampleColor.a * v_color.a;
    if (opacity <= 0.0) discard;
    vec3 color = sampleColor.rgb * v_color.rgb * v_color.a;
    if (v_emission.a > 0.0) {
        vec3 emission = v_emission.rgb;
        if (v_layers.w >= 0.0) emission *= texture(u_colors, atlasUV(v_emissive, v_layers.w)).rgb;
        color += emission * v_emission.a * opacity;
    }
    fragColor = vec4(min(color, vec3(65504.0)), opacity);
}
`;

/** Numeric heightfield writer; max blending keeps the highest surface regardless of painter order. */
export const WORLD_HEIGHT_FRAGMENT = `#version 300 es
precision highp float;
precision highp sampler2DArray;
uniform sampler2DArray u_colors;
uniform sampler2DArray u_data;
uniform vec2 u_colorTexel;
uniform vec2 u_dataTexel;
uniform float u_heightStrength;
uniform float u_worldHeightMax;
uniform float u_alphaCutoff;
in vec2 v_corner;
in vec3 v_world;
flat in vec4 v_albedo;
flat in vec4 v_ormh;
flat in vec4 v_layers;
flat in vec4 v_color;
flat in vec3 v_relief;
out vec4 fragColor;
vec3 atlasUV(vec4 rect, float layer, vec2 texel) {
    vec2 margin = texel * 0.5;
    return vec3(clamp(rect.xy + rect.zw * v_corner, rect.xy + margin, rect.xy + rect.zw - margin), layer);
}
void main() {
    float opacity = texture(u_colors, atlasUV(v_albedo, v_layers.x, u_colorTexel)).a * v_color.a;
    if (opacity <= 0.0 || opacity < u_alphaCutoff) discard;
    float z = v_world.z;
    if (v_layers.z >= 0.0 && v_relief.y > 0.0 && u_heightStrength > 0.0) {
        z += texture(u_data, atlasUV(v_ormh, v_layers.z, u_dataTexel)).a
            * v_relief.x * v_relief.y * u_heightStrength;
    }
    fragColor = vec4(clamp(z / u_worldHeightMax, 0.0, 1.0), 0.0, 0.0, 1.0);
}
`;
