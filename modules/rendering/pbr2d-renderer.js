import { TextureAtlasArray } from './texture-atlas.js';
import { createPbrAtlas, loadPbrAtlas } from './pbr-atlas.js';
import {
    pbr2dVertex,
    pbr2dFragment,
    pbr2dWorldVertex,
    WORLD_HEIGHT_FRAGMENT,
} from './pbr2d-shader.js';
import { poseRendererOf } from './pose-renderer.js';
import {
    Pbr2DLightGrid,
    prepareLightProjection,
    projectedPointBounds,
    offscreenLight,
} from './pbr2d-light-grid.js';

// PERF: 한 파츠당 40 float = 160B/frame. 2,000개 × 60fps = 19.2MB/s CPU→GPU 제출량(이론값).
// 기존 6 × 84B/quad와 비교한 제출량이며 GPU 시간/FPS가 아니다.
const INSTANCE_FLOATS = 40;
const TABLE_INSTANCE_FLOATS = 14;
const WORLD_STREAM_FLOATS = 20;
const POSE_FLOATS = 6;
const TABLE_TEXELS = 6;
const RELIEF_BYTES = 8;
const SHADOW_STEPS = Object.freeze([0, 4, 8, 16]);
const WORLD_STEPS = Object.freeze([0, 8, 16, 32]);
const CLEAR_HEIGHT = Object.freeze([0, 0, 0, 0]);
const LIGHTING_MODELS = Object.freeze(['pbr', 'lit', 'relief', 'unlit']);
const DEFAULT_MODELS = Object.freeze(['pbr']);
const SPRITE_MODELS = Object.freeze(['relief']);
const NEUTRAL_FILL = Object.freeze([1, 1, 1]);
const SPRITE_FILL = Object.freeze([0.8, 0.8, 0.8]);
const PROGRAM_RESOLVE = Object.freeze({ program: true });
// PERF: four distinct corners, six indices. A post-transform cache can reuse the two shared corners.
const CORNERS = Float32Array.of(0, 0, 1, 0, 0, 1, 1, 1);
const QUAD_INDICES = Uint16Array.of(0, 1, 2, 2, 1, 3);
const ATTRIBUTES = [
    { name: 'a_corner', size: 2, offset: 0 },
    ...[
        'axes',
        'origin',
        'albedo',
        'normal',
        'ormh',
        'emissive',
        'layers',
        'color',
        'pbr',
        'emission',
    ].map((name, i) => ({ name: 'i_' + name, size: 4, offset: i * 16, source: 'instance' })),
];
const TABLE_ATTRIBUTES = [
    { name: 'a_corner', size: 2, offset: 0 },
    { name: 'i_axes', size: 4, offset: 0, source: 'instance' },
    { name: 'i_origin', size: 4, offset: 16, source: 'instance' },
    { name: 'i_crop', size: 4, offset: 32, source: 'instance' },
    { name: 'i_materialRef', size: 2, offset: 48, source: 'instance' },
];
// World caster stream needs only transform, albedo/height rectangles, layers, coverage and heightScale.
const WORLD_STREAM_ATTRIBUTES = [
    { name: 'a_corner', size: 2, offset: 0 },
    { name: 'i_axes', size: 4, offset: 0, source: 'instance' },
    { name: 'i_origin', size: 4, offset: 16, source: 'instance' },
    { name: 'i_albedo', size: 4, offset: 32, source: 'instance' },
    { name: 'i_ormh', size: 4, offset: 48, source: 'instance' },
    { name: 'i_caster', size: 4, offset: 64, source: 'instance' },
];
function poseAttributes(attributes, offset) {
    return [
        ...attributes,
        { name: 'i_localRect', size: 4, offset, source: 'instance' },
        { name: 'i_poseRef', size: 2, offset: offset + 16, source: 'instance' },
    ];
}

function materialUniforms(uniforms, enabled) {
    return enabled ? { ...uniforms, u_materialTable: '1i' } : uniforms;
}
const UNIFORMS = {
    u_projection: 'matrix3fv',
    u_colors: '1i',
    u_data: '1i',
    u_colorTexel: '2f',
    u_dataTexel: '2f',
    u_ambient: '3f',
    u_lightCount: '1i',
    u_lightPositionRadius: '4fv',
    u_lightColorType: '4fv',
};
const UNLIT_UNIFORMS = {
    u_projection: 'matrix3fv',
    u_colors: '1i',
    u_colorTexel: '2f',
};
const POSE_PROGRAM_UNIFORMS = {
    u_program: '1i',
    u_state: '1i',
    u_overrides: '1i',
    u_programWidth: '1i',
};
const POSED_UNIFORMS = { ...UNIFORMS, ...POSE_PROGRAM_UNIFORMS };
const UNLIT_POSED_UNIFORMS = { ...UNLIT_UNIFORMS, ...POSE_PROGRAM_UNIFORMS };
function reliefAttributes(attributes, offset, enabled) {
    return enabled
        ? [...attributes, { name: 'i_relief', size: 2, offset, source: 'instance' }]
        : attributes;
}

function lightUniforms(uniforms, tiled, spots, environment) {
    return {
        ...uniforms,
        ...(tiled ? { u_tileMasks: '1i', u_tileSize: '1f', u_useTiles: '1i' } : {}),
        ...(spots ? { u_spotAxisOuter: '4fv', u_spotInner: '1fv' } : {}),
        ...(environment
            ? { u_envSharp: '4f', u_envBlur: '4f', u_envInfo: '3f', u_envDiffuse: '3f' }
            : {}),
    };
}

function reliefUniforms(uniforms, enabled, maxShadowSteps, maxWorldSteps) {
    if (!enabled) {
        return uniforms;
    }
    return {
        ...uniforms,
        u_heightStrength: '1f',
        ...(maxShadowSteps ? { u_shadowSteps: '1i', u_shadowBias: '1f' } : {}),
        ...(maxWorldSteps
            ? { u_worldMap: '1i', u_worldBounds: '4f', u_worldSettings: '4f', u_worldSteps: '1i' }
            : {}),
    };
}

const WHITE = Object.freeze([1, 1, 1, 1]);
const WHITE_RGB = Object.freeze([1, 1, 1]);
const BLACK = Object.freeze([0, 0, 0]);
const EMPTY_LIGHTS = Object.freeze([]);

function range(value, min, max, name) {
    if (!Number.isFinite(value) || value < min || value > max) {
        throw new RangeError(name + ' is out of range');
    }
    return value;
}

function vector(value, length, min, max, name) {
    if (value?.length !== length) {
        throw new TypeError(name + ' must have ' + length + ' components');
    }
    for (let i = 0; i < length; i++) {
        range(value[i], min, max, name);
    }
    return value;
}

function writeUv(out, offset, region, x, y, width, height) {
    if (!region) {
        out.fill(0, offset, offset + 4);
        return;
    }
    out[offset] = (region.x + x) / region.atlas.width;
    out[offset + 1] = (region.y + y) / region.atlas.height;
    out[offset + 2] = width / region.atlas.width;
    out[offset + 3] = height / region.atlas.height;
}

function plane(source, width, height) {
    if (
        !Number.isSafeInteger(width) ||
        !Number.isSafeInteger(height) ||
        width < 1 ||
        height < 1 ||
        source?.width !== width ||
        source?.height !== height ||
        !(source.data instanceof Uint8Array || source.data instanceof Uint8ClampedArray) ||
        source.data.length !== width * height * 4
    ) {
        throw new TypeError('Material maps must be aligned RGBA byte planes');
    }
}

function srgbToLinear(value) {
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
}

function linearToSrgb(value) {
    return value <= 0.0031308 ? 12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055;
}

// Only on asset creation. Premultiply in linear space, then encode into the sRGB atlas.
// GPU filtering therefore interpolates premultiplied linear colors, not straight encoded colors.
function prepareAlbedo(source) {
    const DATA = new Uint8Array(source.data);
    for (let i = 0; i < DATA.length; i += 4) {
        const A = DATA[i + 3] / 255;
        if (A === 1) {
            continue;
        }
        for (let channel = 0; channel < 3; channel++) {
            DATA[i + channel] = Math.round(
                255 * linearToSrgb(srgbToLinear(DATA[i + channel] / 255) * A),
            );
        }
    }
    return { width: source.width, height: source.height, data: DATA };
}

/**
 * Ordered, opt-in forward-lit sprites over WebGLDevice. Each submitted instance is a unit quad
 * transformed by a caller-owned affine matrix. Output is linear premultiplied RGBA into a
 * caller-owned bound render target. No camera, game sorting, postprocessing or simulation policy.
 */
export class Pbr2DRenderer {
    #orderedInstances;

    /**
     * PERF: 아래 비용은 구조적 상한/계산값이며 장치별 GPU 시간(ms)은 실제 timer query로 측정한다.
     * @param {object} device 호출자 소유 WebGLDevice.
     * @param {object} [options]
     * @param {number} [options.maxInstances=2048] 연속 구간 N개의 draw = ceil(N / capacity).
     * CPU staging과 GPU instance buffer는 각각 capacity × 160B 선할당(기본 각각 320KiB).
     * 용량이 작으면 draw/업로드 호출이 늘고, 커지면 예약 메모리가 증가한다.
     * @param {'pbr'|'sprite'} [options.lightingProfile='pbr'] sprite는 원본 색 기반 스프라이트 입체 조명.
     * @param {string[]} [options.lightingModels] 직접 선택 시 프로필보다 우선. pbr/lit/relief/unlit 중 첫 모델이 draw 기본값.
     * PERF: lit은 정규화 half-vector/GGX/Smith/Fresnel 대신 fragment당 reflection 1회 및 광원당 dot/제곱 lobe.
     * unlit은 광원 루프/normal/ORMH reads와 data sampler를 컴파일 단계에서 제외한다.
     * 모델마다 static(선택 시 pose) 프로그램만 추가; atlas/instance buffer 공유. 모델 전환은 명시적 draw 경계.
     * @param {number} [options.materialCapacity=0] 0: 기존 stream, 양수: 고정 크기 GPU 재질 테이블.
     * PERF: table은 정적/pose 각각 56/80B(높이 포함), stream은 160/184B(+높이 8B).
     * RGBA32F 재질 행은 96B(높이 포함 112B), 256행이면 GPU 24/28KiB + 복구 CPU 원본.
     * 정점당 최대 6/7 texelFetch, sampler 1개 추가; indexed quad 캐시 효율에 따라 실제 비용이 다르다.
     * 동일 재질 ID를 공유하고 crop/opacity/emission scale은 인스턴스별 유지. 등록/해제만 frame 밖 업로드.
     * GPU 실측 전 기존 stream을 기본값으로 유지한다.
     * @param {number} [options.maxLights=8] 컴파일된 광원 상한 1..32. 광원별 draw는 없다.
     * 실제 가시 목록 L개 × 조명 fragment F개의 검사 상한. 1080p 1회 피복에서 8/20/32광원은
     * 약 16.59/41.47/66.36M 검사/frame; overlap이 늘면 F도 증가한다. GPU ms는 별도 실측.
     * 광원 uniform 배열 32B × capacity; 활성 광원이 적어도 컴파일 상한은 달라지지 않는다.
     * @param {object|null} [options.tiledLights=null] {width,height,tileSize:16/32/64/128}.
     * PERF: 고정 grid RGBA32F 16B/tile, CPU staging 20B/tile, 복구 원본 별도.
     * 1080p 32px tile=2,040개(32,640B/grid). 변경된 마스크만 grid 업로드, fragment당 1 read + 후보 순회.
     * 광원/타일 멤버십 CPU 비용과 shader mask 연산은 별도. 밀집/소수 광원에서는 일반 forward가 유리할 수 있다.
     * 미선택 시 관련 sampler/texture/shader는 없고, useTiles:false로 실행 중 비교 가능.
     * @param {boolean} [options.spotLights=false] 원뿔 조명, 선택 시 20B/light CPU uniform 배열.
     * @param {object|null} [options.environment=null] {reflection, blurred?, diffuse?} sRGB equirectangular byte planes.
     * PERF: 기존 색상 atlas 안에 로딩 시 등록. 최대 2 texture samples/covered fragment, 광원 수와 무관.
     * 추가 sampler/pass/instance bytes 없음. environmentIntensity:0은 샘플을 생략. 실제 GPU ms 별도 측정.
     * @param {object} [options.atlas] 색상/데이터 각각의 width × height × layers × 4B GPU 예약량.
     * 1024² × 1 layer 기준 배열당 4MiB, 모두 사용하면 8MiB. 미사용 데이터 배열은 생성하지 않는다.
     * 기존 image atlas 및 복구용 CPU 원본/패딩 bytes는 별도. 프레임 중 재할당하지 않는다.
     * @param {boolean} [options.gpuPoses=false] 기존 GPU pose program을 공유. 선택 시 184B/instance
     * (+24B, 2,048개 기준 CPU/GPU 각각 +48KiB), sampler 5개, vertex attribute 13개가 필요하다.
     * pose당 기존 state/override 텍스처 비용은 별도. indexed quad의 고유 정점은 4개(인덱스 6개)다.
     * 실제 정점 캐시 재사용/키프레임 실행 횟수 및 GPU ms는 기기에 따라 다르다.
     * 동일 pose owner 내 일반/포즈 quad는 한 배치에 남고 추가 pose pass는 만들지 않는다.
     * @param {boolean} [options.heightLighting=false] ORMH.A 높이만으로 조명 위치를 보정한다.
     * 기존 ORM 샘플을 재사용한다. true일 때 +8B/instance(+16KiB씩 기본 CPU/GPU staging).
     * @param {number} [options.maxShadowSteps=0] 0/4/8/16. heightLighting 필수, 생성 시 컴파일.
     * draw에서 shadowSteps와 light.selfShadow:true를 함께 지정해야 ray marching을 수행한다.
     * PERF: F(조명 fragment) × S(그림자 광원 수) × steps(최대 16) 추가 height reads 상한.
     * 1080p 1회 피복, 그림자 광원 1개 × 8 steps = 최대 16.59M reads/frame; 20개면 331.78M.
     * 추가 draw/texture/target은 없지만 모바일 fill-rate 비용이 크다. GPU ms 별도 실측.
     * @param {object|null} [options.worldShadows=null] { width, height, maxSteps: 8/16/32 }.
     * PERF: heightLighting 필수. RGBA8 높이 맵 width×height×4B(512²=1MiB), sampler +1.
     * 캐스터 C개마다 ceil(C/capacity) 추가 draw. 전용 stream 80/104B, table 56/80B(일반/pose).
     * 기존 scene staging/buffer를 공유하고 normal/emissive/BRDF 값을 제출하지 않는다. 광원 수와 무관.
     * 수광 fragment당 선택된 광원×steps 추가 nearest reads. 자체 그림자와 같은 광원에서 중복 실행하지 않는다.
     * 모든 프로그램/타깃/버퍼는 로딩 시 준비한다. 미선택 시 world map 자원을 생성하지 않는다.
     */
    constructor(
        device,
        {
            maxInstances = 2048,
            maxLights = 8,
            lightingProfile = 'pbr',
            lightingModels = lightingProfile === 'sprite' ? SPRITE_MODELS : DEFAULT_MODELS,
            materialCapacity = 0,
            atlas = {},
            gpuPoses = false,
            heightLighting = false,
            maxShadowSteps = 0,
            worldShadows = null,
            tiledLights = null,
            spotLights = false,
            environment = null,
            canvasComposite = false,
        } = {},
    ) {
        if (!device?.createPipeline || !device.draw || device.state !== 'ready' || device.active) {
            throw new TypeError('A ready WebGLDevice outside a frame is required');
        }
        if (typeof gpuPoses !== 'boolean') {
            throw new TypeError('gpuPoses must be a boolean');
        }
        if (
            typeof heightLighting !== 'boolean' ||
            !SHADOW_STEPS.includes(maxShadowSteps) ||
            (maxShadowSteps > 0 && !heightLighting)
        ) {
            throw new RangeError('Height lighting is required for maxShadowSteps 4, 8 or 16');
        }
        const MAX_WORLD_STEPS = worldShadows?.maxSteps ?? 0;
        if (
            worldShadows !== null &&
            (!heightLighting ||
                ![8, 16, 32].includes(MAX_WORLD_STEPS) ||
                !Number.isSafeInteger(worldShadows.width) ||
                !Number.isSafeInteger(worldShadows.height) ||
                worldShadows.width < 1 ||
                worldShadows.height < 1 ||
                worldShadows.width > device.maxTextureSize ||
                worldShadows.height > device.maxTextureSize)
        ) {
            throw new RangeError(
                'World shadows require heightLighting and a valid map size / maxSteps',
            );
        }
        if (lightingProfile !== 'pbr' && lightingProfile !== 'sprite') {
            throw new TypeError('lightingProfile must be pbr or sprite');
        }
        if (
            !Array.isArray(lightingModels) ||
            !lightingModels.length ||
            lightingModels.some((model) => !LIGHTING_MODELS.includes(model)) ||
            new Set(lightingModels).size !== lightingModels.length
        ) {
            throw new TypeError(
                'lightingModels must be a nonempty unique list of pbr, lit, relief or unlit',
            );
        }
        const HAS_LIGHTING = lightingModels.some((model) => model !== 'unlit');
        if (typeof spotLights !== 'boolean' || (spotLights && !HAS_LIGHTING)) {
            throw new TypeError('Spot lights require a lighted model');
        }
        if (!HAS_LIGHTING && (heightLighting || tiledLights !== null)) {
            throw new TypeError('Height/tiled lighting requires a lighted model');
        }
        const ENVIRONMENT = environment !== null;
        if (ENVIRONMENT) {
            if (!HAS_LIGHTING) {
                throw new TypeError('Environment lighting requires a lighted model');
            }
            const MAP = environment?.reflection;
            plane(MAP, MAP?.width, MAP?.height);
            if (environment.blurred != null) {
                const BLUR = environment.blurred;
                plane(BLUR, BLUR.width, BLUR.height);
            }
            vector(environment.diffuse ?? BLACK, 3, 0, 1, 'environment diffuse');
        }
        const TILED = tiledLights !== null;
        if (TILED && (!tiledLights || typeof tiledLights !== 'object')) {
            throw new TypeError('tiledLights requires a grid configuration');
        }
        if (
            !Number.isSafeInteger(materialCapacity) ||
            materialCapacity < 0 ||
            materialCapacity > device.maxTextureSize ||
            (materialCapacity > 0 &&
                device.maxTextureSize < TABLE_TEXELS + (heightLighting ? 1 : 0))
        ) {
            throw new RangeError('Invalid PBR material table capacity');
        }
        const TABLE = materialCapacity > 0,
            POSE_OFFSET = TABLE ? TABLE_INSTANCE_FLOATS : INSTANCE_FLOATS,
            BASE_STRIDE = (POSE_OFFSET + (gpuPoses ? POSE_FLOATS : 0)) * 4,
            STREAM_RELIEF = heightLighting && !TABLE,
            STRIDE = BASE_STRIDE + (STREAM_RELIEF ? RELIEF_BYTES : 0),
            BASE_ATTRIBUTES = TABLE ? TABLE_ATTRIBUTES : ATTRIBUTES,
            STATIC_ATTRIBUTES = reliefAttributes(BASE_ATTRIBUTES, BASE_STRIDE, STREAM_RELIEF),
            ANIMATED_ATTRIBUTES = gpuPoses
                ? reliefAttributes(
                      poseAttributes(BASE_ATTRIBUTES, POSE_OFFSET * 4),
                      BASE_STRIDE,
                      STREAM_RELIEF,
                  )
                : null;
        if (
            !Number.isSafeInteger(maxInstances) ||
            maxInstances < 1 ||
            maxInstances * STRIDE > device.maxBufferBytes
        ) {
            throw new RangeError('Invalid PBR instance capacity');
        }
        if (!Number.isSafeInteger(maxLights) || maxLights < 1 || maxLights > 32) {
            throw new RangeError('PBR maxLights must be an integer from 1 to 32');
        }
        if (
            device.maxTextures <
                (HAS_LIGHTING ? 2 : 1) +
                    (gpuPoses ? 3 : 0) +
                    (MAX_WORLD_STEPS ? 1 : 0) +
                    (TABLE ? 1 : 0) +
                    (TILED ? 1 : 0) ||
            device.maxVertexAttributes <
                (gpuPoses ? ANIMATED_ATTRIBUTES.length : STATIC_ATTRIBUTES.length)
        ) {
            throw new Error('Insufficient GPU texture units or vertex attributes for PBR sprites');
        }
        if (
            typeof canvasComposite !== 'boolean' ||
            (canvasComposite &&
                (lightingModels.includes('unlit') ||
                    heightLighting ||
                    worldShadows ||
                    tiledLights ||
                    spotLights ||
                    environment))
        ) {
            throw new RangeError(
                'Canvas PBR does not support unlit, height, shadow, tile, spot or environment',
            );
        }
        this.canvasComposite = canvasComposite;
        this.device = device;
        this.maxInstances = maxInstances;
        this.maxLights = maxLights;
        this.lightingModels = Object.freeze([...lightingModels]);
        this.hasLighting = HAS_LIGHTING;
        this.gpuPoses = gpuPoses;
        this.heightLighting = heightLighting;
        this.maxShadowSteps = maxShadowSteps;
        this.maxWorldSteps = MAX_WORLD_STEPS;
        this.poseOffset = POSE_OFFSET;
        this.worldPoseOffset = TABLE ? TABLE_INSTANCE_FLOATS : WORLD_STREAM_FLOATS;
        this.worldInstanceFloats = this.worldPoseOffset + (gpuPoses ? POSE_FLOATS : 0);
        this.reliefOffset = BASE_STRIDE / 4;
        this.instanceFloats = STRIDE / 4;
        const { colorLayers: COLOR_LAYERS, dataLayers: DATA_LAYERS, ...ATLAS_OPTIONS } = atlas;
        this.atlasOptions = { width: 1024, height: 1024, layers: 1, ...ATLAS_OPTIONS };
        this.colorAtlasLayers = COLOR_LAYERS ?? this.atlasOptions.layers;
        this.dataAtlasLayers = DATA_LAYERS ?? this.atlasOptions.layers;
        this.materials = new Map();
        this.materialCapacity = materialCapacity;
        this.materialTable = null;
        this.materialRow = TABLE
            ? new Float32Array((TABLE_TEXELS + (heightLighting ? 1 : 0)) * 4)
            : null;
        this.freeMaterialRows = TABLE
            ? Array.from({ length: materialCapacity }, (_, i) => materialCapacity - 1 - i)
            : null;
        this.colorAtlas = null;
        this.environmentInfo = null;
        this.environmentSharp = null;
        this.environmentBlur = null;
        this.environmentDiffuse = null;
        this.dataAtlas = null;
        this.staging = new Float32Array(maxInstances * this.instanceFloats);
        this.lightPositions = HAS_LIGHTING ? new Float32Array(maxLights * 4) : null;
        this.lightColors = HAS_LIGHTING ? new Float32Array(maxLights * 4) : null;
        this.spotAxes = spotLights ? new Float32Array(maxLights * 4) : null;
        this.spotInner = spotLights ? new Float32Array(maxLights) : null;
        this.lightClip = HAS_LIGHTING ? new Float64Array(8) : null;
        this.lightBounds = HAS_LIGHTING ? new Float64Array(4) : null;
        this.lightGrid = null;
        this.lightStats = {
            candidates: 0,
            active: 0,
            culled: 0,
            tiled: false,
            tiles: 0,
            averageTileLights: 0,
            tileUploadBytes: 0,
        };
        this.disposed = false;
        this.scenePipelines = new Map();
        this.worldPipeline = null;
        this.worldPosePipeline = null;
        this.worldMap = null;
        this.worldFrame = -1;
        this.cornerBuffer = null;
        this.indexBuffer = null;
        this.instanceBuffer = null;
        try {
            if (ENVIRONMENT) {
                const ATLAS = this._atlas('srgb'),
                    MAP = environment.reflection,
                    SHARP = ATLAS.allocate(MAP.width, MAP.height);
                ATLAS.upload(SHARP, MAP, { extendEdges: true });
                let blurred = null;
                if (environment.blurred != null) {
                    const BLUR = environment.blurred;
                    blurred = ATLAS.allocate(BLUR.width, BLUR.height);
                    ATLAS.upload(blurred, BLUR, { extendEdges: true });
                }
                this.environmentSharp = SHARP.uvRect;
                this.environmentBlur = (blurred ?? SHARP).uvRect;
                this.environmentInfo = Float32Array.of(1, SHARP.layer, blurred?.layer ?? -1);
                this.environmentDiffuse = Float32Array.from(environment.diffuse ?? BLACK);
            }
            if (TABLE) {
                this.materialTable = device.createDataTexture(
                    this.materialRow.length / 4,
                    materialCapacity,
                );
            }
            if (TILED) {
                this.lightGrid = new Pbr2DLightGrid(device, tiledLights);
            }
            for (const MODEL of this.lightingModels) {
                const UNLIT = MODEL === 'unlit';
                const FRAGMENT = pbr2dFragment(
                    maxLights,
                    heightLighting,
                    maxShadowSteps,
                    MAX_WORLD_STEPS,
                    MODEL,
                    TILED,
                    spotLights,
                    ENVIRONMENT,
                    canvasComposite,
                );
                const PIPELINES = { static: null, posed: null };
                this.scenePipelines.set(MODEL, PIPELINES);
                PIPELINES.static = device.createPipeline({
                    vertex: pbr2dVertex(false, heightLighting && !UNLIT, TABLE, canvasComposite),
                    fragment: FRAGMENT,
                    stride: 8,
                    instanceStride: STRIDE,
                    attributes: STATIC_ATTRIBUTES,
                    uniforms: lightUniforms(
                        materialUniforms(
                            UNLIT
                                ? UNLIT_UNIFORMS
                                : canvasComposite
                                  ? { ...UNIFORMS, u_canvasAlphaCutoff: '1f' }
                                  : reliefUniforms(
                                        UNIFORMS,
                                        heightLighting,
                                        maxShadowSteps,
                                        MAX_WORLD_STEPS,
                                    ),
                            TABLE,
                        ),
                        TILED && !UNLIT,
                        spotLights && !UNLIT,
                        ENVIRONMENT && !UNLIT,
                    ),
                });
                if (gpuPoses) {
                    PIPELINES.posed = device.createPipeline({
                        vertex: pbr2dVertex(true, heightLighting && !UNLIT, TABLE, canvasComposite),
                        fragment: FRAGMENT,
                        stride: 8,
                        instanceStride: STRIDE,
                        attributes: ANIMATED_ATTRIBUTES,
                        uniforms: lightUniforms(
                            materialUniforms(
                                UNLIT
                                    ? UNLIT_POSED_UNIFORMS
                                    : canvasComposite
                                      ? { ...POSED_UNIFORMS, u_canvasAlphaCutoff: '1f' }
                                      : reliefUniforms(
                                            POSED_UNIFORMS,
                                            heightLighting,
                                            maxShadowSteps,
                                            MAX_WORLD_STEPS,
                                        ),
                                TABLE,
                            ),
                            TILED && !UNLIT,
                            spotLights && !UNLIT,
                            ENVIRONMENT && !UNLIT,
                        ),
                    });
                }
            }
            if (MAX_WORLD_STEPS) {
                const WORLD_UNIFORMS = {
                    u_projection: 'matrix3fv',
                    u_colors: '1i',
                    u_data: '1i',
                    u_colorTexel: '2f',
                    u_dataTexel: '2f',
                    u_heightStrength: '1f',
                    u_worldHeightMax: '1f',
                    u_alphaCutoff: '1f',
                };
                this.worldMap = device.createRenderTarget(worldShadows.width, worldShadows.height, {
                    filter: 'nearest',
                });
                const WORLD_ATTRIBUTES = TABLE ? TABLE_ATTRIBUTES : WORLD_STREAM_ATTRIBUTES;
                this.worldPipeline = device.createPipeline({
                    vertex: pbr2dWorldVertex(false, TABLE),
                    fragment: WORLD_HEIGHT_FRAGMENT,
                    stride: 8,
                    instanceStride: this.worldInstanceFloats * 4,
                    attributes: WORLD_ATTRIBUTES,
                    uniforms: materialUniforms(WORLD_UNIFORMS, TABLE),
                });
                if (gpuPoses) {
                    this.worldPosePipeline = device.createPipeline({
                        vertex: pbr2dWorldVertex(true, TABLE),
                        fragment: WORLD_HEIGHT_FRAGMENT,
                        stride: 8,
                        instanceStride: this.worldInstanceFloats * 4,
                        attributes: poseAttributes(WORLD_ATTRIBUTES, this.worldPoseOffset * 4),
                        uniforms: materialUniforms(
                            { ...WORLD_UNIFORMS, ...POSE_PROGRAM_UNIFORMS },
                            TABLE,
                        ),
                    });
                }
            }
            this.cornerBuffer = device.createVertexBuffer({ capacityBytes: CORNERS.byteLength });
            this.indexBuffer = device.createIndexBuffer({ capacityBytes: QUAD_INDICES.byteLength });
            this.instanceBuffer = device.createVertexBuffer({
                capacityBytes: this.staging.byteLength,
            });
            device.uploadVertices(this.cornerBuffer, CORNERS);
            device.uploadIndices(this.indexBuffer, QUAD_INDICES);
        } catch (error) {
            this.dispose();
            throw error;
        }
        this.restoreCount = device.stats.restores;
        this.colorTexel = new Float32Array(2);
        this.dataTexel = new Float32Array(2);
        this.uniforms = {
            u_projection: null,
            u_colors: 0,
            u_data: 1,
            u_colorTexel: this.colorTexel,
            u_dataTexel: this.dataTexel,
            u_ambient: BLACK,
            u_lightCount: 0,
            u_lightPositionRadius: this.lightPositions,
            u_lightColorType: this.lightColors,
        };
        if (ENVIRONMENT) {
            this.uniforms.u_envSharp = this.environmentSharp;
            this.uniforms.u_envBlur = this.environmentBlur;
            this.uniforms.u_envInfo = this.environmentInfo;
            this.uniforms.u_envDiffuse = this.environmentDiffuse;
        }
        if (spotLights) {
            this.uniforms.u_spotAxisOuter = this.spotAxes;
            this.uniforms.u_spotInner = this.spotInner;
        }
        if (heightLighting) {
            this.uniforms.u_heightStrength = 1;
            if (maxShadowSteps) {
                this.uniforms.u_shadowSteps = 0;
                this.uniforms.u_shadowBias = 0.015;
            }
        }
        if (MAX_WORLD_STEPS) {
            this.worldBounds = new Float32Array(4);
            this.worldSettings = new Float32Array(4);
            this.worldProjection = new Float32Array(9);
            this.uniforms.u_worldMap = 2;
            this.uniforms.u_worldBounds = this.worldBounds;
            this.uniforms.u_worldSettings = this.worldSettings;
            this.uniforms.u_worldSteps = 0;
        }
        this.command = {
            pipeline: null,
            buffer: this.cornerBuffer,
            indexBuffer: this.indexBuffer,
            instanceBuffer: this.instanceBuffer,
            count: QUAD_INDICES.length,
            instances: 1,
            uniforms: this.uniforms,
            textures: MAX_WORLD_STEPS ? [null, null, this.worldMap] : [null, null],
            blend: 'source-over',
        };
        if (gpuPoses) {
            this.poseUniforms = {
                ...this.uniforms,
                u_program: 2,
                u_state: 3,
                u_overrides: 4,
                u_programWidth: 0,
            };
            if (MAX_WORLD_STEPS) {
                this.poseUniforms.u_worldMap = 5;
            }
            this.poseCommand = {
                ...this.command,
                pipeline: null,
                uniforms: this.poseUniforms,
                textures: MAX_WORLD_STEPS
                    ? [null, null, null, null, null, this.worldMap]
                    : [null, null, null, null, null],
            };
        }
        if (this.scenePipelines.has('unlit')) {
            this.unlitCommand = {
                ...this.command,
                uniforms: { u_projection: null, u_colors: 0, u_colorTexel: this.colorTexel },
                textures: [null],
            };
            if (gpuPoses) {
                this.unlitPoseCommand = {
                    ...this.unlitCommand,
                    uniforms: {
                        ...this.unlitCommand.uniforms,
                        u_program: 1,
                        u_state: 2,
                        u_overrides: 3,
                        u_programWidth: 0,
                    },
                    textures: [null, null, null, null],
                };
            }
        }
        if (MAX_WORLD_STEPS) {
            this.worldCommand = {
                ...this.command,
                pipeline: this.worldPipeline,
                uniforms: {
                    u_projection: this.worldProjection,
                    u_colors: 0,
                    u_data: 1,
                    u_colorTexel: this.colorTexel,
                    u_dataTexel: this.dataTexel,
                    u_heightStrength: 1,
                    u_worldHeightMax: 1,
                    u_alphaCutoff: 0.5,
                },
                textures: [null, null],
                blend: 'max',
            };
            if (gpuPoses) {
                this.worldPoseCommand = {
                    ...this.worldCommand,
                    pipeline: this.worldPosePipeline,
                    uniforms: {
                        ...this.worldCommand.uniforms,
                        u_program: 2,
                        u_state: 3,
                        u_overrides: 4,
                        u_programWidth: 0,
                    },
                    textures: [null, null, null, null, null],
                };
            }
        }
        if (TABLE) {
            // Append the table after each command's existing samplers; pose/world units never overlap.
            for (const COMMAND of [
                this.command,
                this.poseCommand,
                this.unlitCommand,
                this.unlitPoseCommand,
                this.worldCommand,
                this.worldPoseCommand,
            ]) {
                if (COMMAND) {
                    COMMAND.uniforms.u_materialTable = COMMAND.textures.length;
                    COMMAND.textures.push(this.materialTable);
                }
            }
        }
        if (TILED) {
            for (const COMMAND of [this.command, this.poseCommand]) {
                if (COMMAND) {
                    COMMAND.uniforms.u_tileMasks = COMMAND.textures.length;
                    COMMAND.uniforms.u_tileSize = this.lightGrid.tileSize;
                    COMMAND.uniforms.u_useTiles = 0;
                    COMMAND.textures.push(this.lightGrid.texture);
                }
            }
        }
    }

    _ready() {
        if (this.disposed || this.device.state !== 'ready') {
            throw new Error('PBR renderer is not ready');
        }
    }

    _assetsReady() {
        this._ready();
        if (this.device.active) {
            throw new Error('Create and release PBR materials outside a frame');
        }
    }

    _atlas(kind) {
        const KEY = kind === 'srgb' ? 'colorAtlas' : 'dataAtlas';
        if (!this[KEY] || this[KEY].disposed) {
            this[KEY] = new TextureAtlasArray(this.device, {
                ...this.atlasOptions,
                layers: kind === 'srgb' ? this.colorAtlasLayers : this.dataAtlasLayers,
                filter: 'linear',
                contentKind: kind,
            });
        }
        return this[KEY];
    }

    /** Prepare a named sprite atlas from already authored RGBA planes, outside a frame. */
    createAtlas(options) {
        this._assetsReady();
        return createPbrAtlas(this, options);
    }

    /** Fetch and decode the maps and JSON header before registering one shared material. */
    async loadAtlas(options) {
        this._assetsReady();
        return loadPbrAtlas(this, options);
    }

    /**
     * Maps have the same untrimmed dimensions. All factors and light colors use linear values.
     * PERF: albedo 1 sample/covered fragment; optional normal, ormh, emissive add 1 sample each.
     * All maps use 4B/texel plus gutters and reserved atlas space, not 4 additional draw calls.
     * Omit unused maps to skip samples. Setting a factor to zero does not remove a present map's sample.
     * Asset registration performs pixel conversion, copies and upload outside the frame; reuse material handles.
     */
    createMaterial({ textures, factors = {} } = {}) {
        this._assetsReady();
        const ALBEDO = textures?.albedo,
            WIDTH = ALBEDO?.width,
            HEIGHT = ALBEDO?.height;
        plane(ALBEDO, WIDTH, HEIGHT);
        const MAPS = [
            ALBEDO,
            this.hasLighting ? textures.normal : null,
            this.hasLighting ? textures.ormh : null,
            textures.emissive,
        ];
        for (let i = 1; i < MAPS.length; i++) {
            if (MAPS[i] != null) {
                plane(MAPS[i], WIDTH, HEIGHT);
            }
        }
        const COLOR = new Float32Array(vector(factors.baseColor ?? WHITE, 4, 0, 1, 'baseColor'));
        const PBR = Float32Array.of(
            range(factors.normalStrength ?? 1, 0, 16, 'normalStrength'),
            range(factors.occlusionStrength ?? 1, 0, 1, 'occlusionStrength'),
            range(factors.roughness ?? 1, 0, 1, 'roughness'),
            range(factors.metallic ?? (textures.ormh ? 1 : 0), 0, 1, 'metallic'),
        );
        const EMISSION_COLOR = vector(
            factors.emissiveColor ?? (textures.emissive ? WHITE_RGB : BLACK),
            3,
            0,
            1,
            'emissiveColor',
        );
        const EMISSION = Float32Array.of(
            EMISSION_COLOR[0],
            EMISSION_COLOR[1],
            EMISSION_COLOR[2],
            range(factors.emissiveIntensity ?? 1, 0, 65504, 'emissiveIntensity'),
        );
        const HEIGHT_SCALE = range(factors.heightScale ?? 0, 0, 1, 'heightScale'),
            SHADOW_STRENGTH = range(factors.selfShadowStrength ?? 1, 0, 1, 'selfShadowStrength');
        if (HEIGHT_SCALE > 0 && (!this.heightLighting || !textures.ormh)) {
            throw new TypeError(
                'A height-enabled renderer and ORMH map are required for heightScale',
            );
        }
        const ROW = this.materialTable ? this.freeMaterialRows.at(-1) : -1;
        if (ROW === undefined) {
            throw new RangeError('PBR material table is full');
        }
        const REGIONS = [null, null, null, null];
        try {
            for (let i = 0; i < MAPS.length; i++) {
                if (MAPS[i] == null) {
                    continue;
                }
                const ATLAS = this._atlas(i === 0 || i === 3 ? 'srgb' : 'data');
                const REGION = ATLAS.allocate(WIDTH, HEIGHT);
                REGIONS[i] = REGION;
                ATLAS.upload(REGION, i === 0 ? prepareAlbedo(ALBEDO) : MAPS[i], {
                    extendEdges: true,
                });
            }
            if (this.materialTable) {
                // Store pixel origins (two per texel), layers and immutable factors, not per-frame UVs.
                const DATA = this.materialRow;
                DATA.fill(0);
                const ORIGINS = [0, 4, 6, 2];
                for (let i = 0; i < 4; i++) {
                    const REGION = REGIONS[i];
                    DATA[8 + i] = REGION ? REGION.layer : -1;
                    if (REGION) {
                        DATA[ORIGINS[i]] = REGION.x;
                        DATA[ORIGINS[i] + 1] = REGION.y;
                    }
                }
                DATA.set(COLOR, 12);
                DATA.set(PBR, 16);
                DATA.set(EMISSION, 20);
                if (this.heightLighting) {
                    DATA[24] = HEIGHT_SCALE;
                    DATA[25] = SHADOW_STRENGTH;
                }
                this.device.updateDataTexture(this.materialTable, DATA, { y: ROW, height: 1 });
            }
        } catch (error) {
            for (const REGION of REGIONS) {
                if (REGION) {
                    REGION.atlas.release(REGION);
                }
            }
            for (const ATLAS of [this.colorAtlas, this.dataAtlas]) {
                if (ATLAS && !ATLAS.disposed && ATLAS.stats.liveRegions === 0) {
                    ATLAS.dispose();
                }
            }
            throw error;
        }
        const HANDLE = Object.freeze({ width: WIDTH, height: HEIGHT });
        if (this.materialTable) {
            this.freeMaterialRows.pop();
        }
        this.materials.set(HANDLE, {
            row: ROW,
            regions: REGIONS,
            color: COLOR,
            pbr: PBR,
            emission: EMISSION,
            heightScale: HEIGHT_SCALE,
            selfShadowStrength: SHADOW_STRENGTH,
        });
        return HANDLE;
    }

    releaseMaterial(handle) {
        this._assetsReady();
        const MATERIAL = this.materials.get(handle);
        if (!MATERIAL) {
            return false;
        }
        for (const REGION of MATERIAL.regions) {
            if (REGION) {
                REGION.atlas.release(REGION);
            }
        }
        this.materials.delete(handle);
        if (this.materialTable) {
            this.freeMaterialRows.push(MATERIAL.row);
        }
        return true;
    }

    _lights(lights, clip) {
        if (!Array.isArray(lights) || (!clip && lights.length > this.maxLights)) {
            throw new RangeError('Visible light list exceeds the configured PBR light capacity');
        }
        let count = 0;
        for (let i = 0; i < lights.length; i++) {
            const LIGHT = lights[i],
                DIRECTIONAL = LIGHT.type === 'directional',
                SPOT = LIGHT.type === 'spot';
            if (!DIRECTIONAL && !SPOT && LIGHT.type !== 'point') {
                throw new TypeError('PBR light type must be point, directional or spot');
            }
            if (SPOT && !this.spotAxes) {
                throw new TypeError('Spot light requires spotLights: true');
            }
            const POSITION = vector(
                DIRECTIONAL ? LIGHT.direction : LIGHT.position,
                3,
                -1e12,
                1e12,
                'light position/direction',
            );
            if (DIRECTIONAL && Math.hypot(POSITION[0], POSITION[1], POSITION[2]) < 0.0001) {
                throw new RangeError(
                    'Directional light must have a nonzero direction towards the light',
                );
            }
            const COLOR = vector(LIGHT.color ?? WHITE_RGB, 3, 0, 1, 'light color');
            const INTENSITY = range(LIGHT.intensity ?? 1, 0, 65504, 'light intensity');
            const RADIUS = DIRECTIONAL ? 0 : range(LIGHT.radius, 0.0001, 1e12, 'light radius');
            let axis, norm, inner, outer;
            if (SPOT) {
                axis = vector(LIGHT.direction, 3, -1e12, 1e12, 'spot direction');
                norm = Math.hypot(axis[0], axis[1], axis[2]);
                if (norm < 0.0001) {
                    throw new RangeError('Spot direction must be nonzero');
                }
                inner = Math.fround(
                    Math.cos(
                        range(LIGHT.innerAngle ?? Math.PI / 9, 0, Math.PI / 2, 'spot inner angle'),
                    ),
                );
                outer = Math.fround(
                    Math.cos(
                        range(LIGHT.outerAngle ?? Math.PI / 6, 0, Math.PI / 2, 'spot outer angle'),
                    ),
                );
                if (inner <= outer) {
                    throw new RangeError(
                        'Spot inner angle must be smaller than outer angle at float precision',
                    );
                }
            }
            if (clip && !DIRECTIONAL) {
                projectedPointBounds(clip, POSITION, RADIUS, this.lightBounds);
                if (offscreenLight(this.lightBounds)) {
                    continue;
                }
            }
            if (count >= this.maxLights) {
                throw new RangeError(
                    'Visible light list exceeds the configured PBR light capacity',
                );
            }
            const OFFSET = count * 4;
            this.lightPositions.set(POSITION, OFFSET);
            this.lightPositions[OFFSET + 3] = RADIUS;
            this.lightColors[OFFSET] = COLOR[0] * INTENSITY;
            this.lightColors[OFFSET + 1] = COLOR[1] * INTENSITY;
            this.lightColors[OFFSET + 2] = COLOR[2] * INTENSITY;
            // Bits 0=directional, 1=local shadow, 2=world shadow, 3=spot.
            this.lightColors[OFFSET + 3] =
                (DIRECTIONAL ? 1 : 0) +
                (this.maxShadowSteps && LIGHT.selfShadow === true ? 2 : 0) +
                (this.maxWorldSteps && LIGHT.castShadow === true ? 4 : 0) +
                (SPOT ? 8 : 0);
            if (SPOT) {
                this.spotAxes[OFFSET] = axis[0] / norm;
                this.spotAxes[OFFSET + 1] = axis[1] / norm;
                this.spotAxes[OFFSET + 2] = axis[2] / norm;
                this.spotAxes[OFFSET + 3] = outer;
                this.spotInner[count] = inner;
            }
            count++;
        }
        this.uniforms.u_lightCount = count;
        this.lightStats.candidates = lights.length;
        this.lightStats.active = count;
        this.lightStats.culled = lights.length - count;
    }

    _resetTileStats() {
        this.lightStats.tiled = false;
        this.lightStats.tiles = 0;
        this.lightStats.averageTileLights = this.lightStats.active;
        this.lightStats.tileUploadBytes = 0;
    }

    _write(instance, offset, owner, worldPass) {
        const HANDLE = instance.material,
            MATERIAL = this.materials.get(HANDLE);
        if (!MATERIAL) {
            throw new TypeError('PBR instance requires a live material from this renderer');
        }
        const MATRIX = vector(instance.matrix, 6, -1e12, 1e12, 'sprite matrix');
        const DET = MATRIX[0] * MATRIX[3] - MATRIX[1] * MATRIX[2];
        if (Math.abs(DET) < 0.00000001) {
            throw new RangeError('Sprite matrix must be nonsingular');
        }
        const FRAME = instance.frame;
        let x = 0,
            y = 0,
            width = HANDLE.width,
            height = HANDLE.height;
        if (FRAME != null) {
            vector(FRAME, 4, 0, Number.MAX_SAFE_INTEGER, 'sprite frame');
            x = FRAME[0];
            y = FRAME[1];
            width = FRAME[2];
            height = FRAME[3];
            if (
                !Number.isSafeInteger(x) ||
                !Number.isSafeInteger(y) ||
                !Number.isSafeInteger(width) ||
                !Number.isSafeInteger(height) ||
                width < 1 ||
                height < 1 ||
                x + width > HANDLE.width ||
                y + height > HANDLE.height
            ) {
                throw new RangeError('Sprite frame must lie inside every material map');
            }
        }
        const OUT = this.staging,
            POSE_OFFSET = worldPass ? this.worldPoseOffset : this.poseOffset;
        if (instance.pose != null) {
            if (!owner) {
                throw new TypeError(
                    'GPU posed PBR instances require gpuPoses:true and a prepared pose',
                );
            }
            const DRAW = owner.resolve(instance.pose, PROGRAM_RESOLVE),
                PART = instance.part,
                RECT = vector(instance.localRect, 4, -1e12, 1e12, 'pose localRect');
            if (
                DRAW.kind !== 'program' ||
                !Number.isInteger(PART) ||
                PART < 0 ||
                PART >= DRAW.partCount
            ) {
                throw new TypeError(
                    'A prepared GPU keyframe pose and valid part index are required',
                );
            }
            if (RECT[2] <= 0 || RECT[3] <= 0) {
                throw new RangeError('Pose localRect extents must be positive');
            }
            OUT.set(RECT, offset + POSE_OFFSET);
            OUT[offset + POSE_OFFSET + 4] = DRAW.row;
            OUT[offset + POSE_OFFSET + 5] = PART;
            owner.noteDraw(instance.pose);
        } else if (owner) {
            OUT[offset + POSE_OFFSET + 4] = -1;
            OUT[offset + POSE_OFFSET + 5] = 0;
        }
        OUT.set(MATRIX, offset);
        OUT[offset + 6] = range(instance.z ?? 0, -1e12, 1e12, 'sprite height');
        OUT[offset + 7] = range(instance.opacity ?? 1, 0, 1, 'sprite opacity');
        const EMISSION_SCALE = range(
            instance.emissiveIntensity ?? 1,
            0,
            65504,
            'sprite emissive intensity',
        );
        if (this.materialTable) {
            OUT[offset + 8] = x;
            OUT[offset + 9] = y;
            OUT[offset + 10] = width;
            OUT[offset + 11] = height;
            OUT[offset + 12] = MATERIAL.row;
            OUT[offset + 13] = EMISSION_SCALE;
            return;
        }
        if (worldPass) {
            const ALBEDO = MATERIAL.regions[0],
                ORMH = MATERIAL.regions[2];
            writeUv(OUT, offset + 8, ALBEDO, x, y, width, height);
            writeUv(OUT, offset + 12, ORMH, x, y, width, height);
            OUT[offset + 16] = ALBEDO.layer;
            OUT[offset + 17] = ORMH ? ORMH.layer : -1;
            OUT[offset + 18] = MATERIAL.color[3];
            OUT[offset + 19] = MATERIAL.heightScale;
            return;
        }
        for (let i = 0; i < 4; i++) {
            const REGION = MATERIAL.regions[i];
            OUT[offset + 24 + i] = REGION ? REGION.layer : -1;
            writeUv(OUT, offset + 8 + i * 4, REGION, x, y, width, height);
        }
        OUT.set(MATERIAL.color, offset + 28);
        OUT.set(MATERIAL.pbr, offset + 32);
        OUT.set(MATERIAL.emission, offset + 36);
        OUT[offset + 39] *= EMISSION_SCALE;
        if (this.heightLighting) {
            OUT[offset + this.reliefOffset] = MATERIAL.heightScale;
            OUT[offset + this.reliefOffset + 1] = MATERIAL.selfShadowStrength;
        }
    }

    /**
     * Draws consecutive instances in their supplied order; no material/light sort and no per-light draw.
     * lightingModel selects one precompiled model for this run. Unlit ignores ambient/lights and rejects shadow steps.
     * Relief defaults to 80% linear fill with direct lights, full albedo with no lights, and no environment fill.
     * cullLights removes only point spheres with no overlap of the affine view. Directional lights always stay.
     * useTiles selects the prepared grid. Non-affine projection falls back to ordinary forward; no light is dropped.
     * Visible lights exceeding maxLights remain an explicit error. No automatic brightness/quality reduction.
     * The caller has already bound a linear color target and flushed earlier target-specific work.
     * PERF: N × stride bytes, stream 160/184B (+height 8B), table 56/80B; ceil(N / maxInstances) draws per call.
     * Pose handles must belong to the same GPU program owner; the renderer never sorts or falls back to CPU.
     * The caller prepares all poses with the existing MeshRenderer before submission.
     * A separately enabled pose matrix-cache owner may have its own cache update pass.
     * Target reservation (one color attachment): 1080p RGBA8 7.91MiB; RGBA16F 15.82MiB; RGBA32F 31.64MiB.
     * RGBA8 clips radiance > 1. PostProcess2D owns HDR resolve and Bloom.
     * heightStrength (0..1) scales material relief. shadowSteps (0/4/8/16) must fit the prepared maximum.
     * shadowBias is in normalized height units. Only light.selfShadow === true performs the height ray march.
     * worldShadowSteps 0/8/16/32 requires a current-frame heightfield and light.castShadow:true.
     * World shadow bias is in world units; strength 0..1. World shadow replaces local march for that light.
     */
    draw(
        instances,
        {
            target,
            canvasDepth = null,
            projection,
            lightingModel = this.lightingModels[0],
            lights = EMPTY_LIGHTS,
            ambient = lightingModel === 'relief'
                ? lights?.length
                    ? SPRITE_FILL
                    : NEUTRAL_FILL
                : BLACK,
            environmentIntensity = this.environmentInfo && lightingModel !== 'relief' ? 1 : 0,
            cullLights = this.lightGrid !== null,
            useTiles = this.lightGrid !== null,
            heightStrength = 1,
            shadowSteps = 0,
            shadowBias = 0.015,
            worldShadowSteps = 0,
            worldShadowBias = 1,
            worldShadowStrength = 1,
        } = {},
    ) {
        this._ready();
        if (this.canvasComposite) {
            if (!this.device.active || this.device.activeRenderTarget || target || !canvasDepth) {
                throw new Error(
                    'Canvas PBR requires an active default framebuffer and canvasDepth',
                );
            }
            const {
                test: TEST = true,
                write: WRITE = false,
                func: FUNC = 'lequal',
                alphaCutoff: CUTOFF = 0,
            } = canvasDepth;
            this.command.depth = { test: TEST, write: WRITE, func: FUNC };
            this.uniforms.u_canvasAlphaCutoff = range(CUTOFF, 0, 1, 'Canvas PBR alpha cutoff');
            if (this.poseCommand) {
                this.poseCommand.depth = this.command.depth;
                this.poseUniforms.u_canvasAlphaCutoff = this.uniforms.u_canvasAlphaCutoff;
            }
        } else if (!this.device.active || !target || this.device.activeRenderTarget !== target) {
            throw new Error('PBR draw requires an explicitly bound linear render target');
        }
        if (!Array.isArray(instances)) {
            throw new TypeError('PBR instances must be an array');
        }
        if (!instances.length) {
            return 0;
        }
        const PIPELINES = this.scenePipelines.get(lightingModel);
        if (!PIPELINES) {
            throw new TypeError('Lighting model must be prepared at renderer construction');
        }
        const PROJECTION = vector(projection, 9, -1e12, 1e12, 'projection');
        if (lightingModel === 'unlit') {
            if (shadowSteps !== 0 || worldShadowSteps !== 0) {
                throw new RangeError('Unlit draws cannot receive shadows');
            }
            this.lightStats.candidates = this.lightStats.active = this.lightStats.culled = 0;
            this._resetTileStats();
            this.unlitCommand.uniforms.u_projection = PROJECTION;
            this.unlitCommand.pipeline = PIPELINES.static;
            if (this.unlitPoseCommand) {
                this.unlitPoseCommand.pipeline = PIPELINES.posed;
            }
            this.device.flushBatchers('pbr2dDraw');
            return this._submit(instances, this.unlitCommand, this.unlitPoseCommand, false, true);
        }
        this.command.pipeline = PIPELINES.static;
        if (this.poseCommand) {
            this.poseCommand.pipeline = PIPELINES.posed;
        }
        this.uniforms.u_projection = PROJECTION;
        this.uniforms.u_ambient = vector(ambient, 3, 0, 65504, 'ambient');
        range(environmentIntensity, 0, 65504, 'environment intensity');
        if (this.environmentInfo) {
            this.environmentInfo[0] = environmentIntensity;
        } else if (environmentIntensity !== 0) {
            throw new TypeError('Environment lighting must be prepared at renderer construction');
        }
        if (
            typeof cullLights !== 'boolean' ||
            typeof useTiles !== 'boolean' ||
            (useTiles && !this.lightGrid)
        ) {
            throw new TypeError('Invalid light culling / tiled grid selection');
        }
        const CLIP =
            (cullLights || useTiles) && prepareLightProjection(PROJECTION, this.lightClip)
                ? this.lightClip
                : null;
        this._lights(lights, cullLights ? CLIP : null);
        this._resetTileStats();
        if (!SHADOW_STEPS.includes(shadowSteps) || shadowSteps > this.maxShadowSteps) {
            throw new RangeError('shadowSteps must be 0, 4, 8 or 16 within the prepared capacity');
        }
        if (this.heightLighting) {
            this.uniforms.u_heightStrength = range(heightStrength, 0, 1, 'heightStrength');
            if (this.maxShadowSteps) {
                this.uniforms.u_shadowSteps = shadowSteps;
                this.uniforms.u_shadowBias = range(shadowBias, 0, 0.1, 'shadowBias');
            }
        }
        if (!WORLD_STEPS.includes(worldShadowSteps) || worldShadowSteps > this.maxWorldSteps) {
            throw new RangeError('worldShadowSteps must fit the prepared capacity');
        }
        if (this.maxWorldSteps) {
            if (
                worldShadowSteps &&
                (this.worldFrame !== this.device.stats.frame ||
                    this.worldCommand.uniforms.u_heightStrength !== this.uniforms.u_heightStrength)
            ) {
                throw new Error(
                    'Build the world height map in this frame with matching heightStrength',
                );
            }
            this.uniforms.u_worldSteps = worldShadowSteps;
            this.worldSettings[1] = range(worldShadowBias, 0, 1e6, 'worldShadowBias');
            this.worldSettings[2] = range(worldShadowStrength, 0, 1, 'worldShadowStrength');
        }
        // Preserve painter order. Submit one contiguous scene run.
        this.device.flushBatchers('pbr2dDraw');
        if (this.lightGrid) {
            this.uniforms.u_useTiles = useTiles && CLIP ? 1 : 0;
            if (this.uniforms.u_useTiles) {
                this.lightGrid.prepare(
                    CLIP,
                    target.width,
                    target.height,
                    this.lightPositions,
                    this.lightColors,
                    this.lightStats.active,
                );
                this.lightStats.tiled = true;
                this.lightStats.tiles = this.lightGrid.tileCount;
                this.lightStats.averageTileLights = this.lightGrid.averageLights;
                this.lightStats.tileUploadBytes = this.lightGrid.uploadBytes;
            }
        }
        return this._submit(instances, this.command, this.poseCommand, false);
    }

    /**
     * Submits an existing painter-ordered list immediately, combining adjacent compatible commands.
     * Reuse the same options object for commands with the same render state in this submission.
     * Different options, different GPU pose owners or a full buffer start another run.
     * The caller still owns frame, render target and interleaving with other renderers.
     * @param {Array<{instance: object, options?: object}>} commands
     * @returns {{instances: number, runs: number, draws: number, splits: {options: number, poseOwner: number, capacity: number}}}
     */
    drawOrdered(commands) {
        this._ready();
        if (!Array.isArray(commands)) {
            throw new TypeError('Ordered PBR commands must be an array');
        }
        const RUN = (this.#orderedInstances ??= []);
        if (RUN.length) {
            throw new Error('Ordered PBR submission is already active');
        }
        const REPORT = {
            instances: commands.length,
            runs: 0,
            draws: 0,
            splits: { options: 0, poseOwner: 0, capacity: 0 },
        };
        let options;
        let owner = null;
        const FLUSH = (reason) => {
            REPORT.draws += this.draw(RUN, options);
            REPORT.runs++;
            if (reason) {
                REPORT.splits[reason]++;
            }
            RUN.length = 0;
            owner = null;
        };
        try {
            for (const COMMAND of commands) {
                const INSTANCE = COMMAND?.instance;
                if (!INSTANCE || typeof INSTANCE !== 'object') {
                    throw new TypeError('Ordered PBR commands require an instance');
                }
                const NEXT_OPTIONS = COMMAND.options;
                const NEXT_OWNER =
                    this.gpuPoses && INSTANCE.pose != null ? poseRendererOf(INSTANCE.pose) : null;
                if (RUN.length) {
                    if (options !== NEXT_OPTIONS) {
                        FLUSH('options');
                    } else if (owner && NEXT_OWNER && owner !== NEXT_OWNER) {
                        FLUSH('poseOwner');
                    } else if (RUN.length === this.maxInstances) {
                        FLUSH('capacity');
                    }
                }
                options = NEXT_OPTIONS;
                owner ??= NEXT_OWNER;
                RUN.push(INSTANCE);
            }
            if (RUN.length) {
                FLUSH();
            }
        } finally {
            RUN.length = 0;
        }
        return REPORT;
    }

    /**
     * Build one shared 2.5D heightfield before the scene target is bound. Caster list is caller-owned.
     * Bounds = [worldMinX, worldMinY, width, height]; z<=0 is empty, heights above maxHeight saturate.
     * Alpha cutoff is binary coverage, not translucent/volumetric shadows. Rebuild once per active frame.
     * PERF: one caster batch per capacity chunk, stream 80/104B or table 56/80B (static/pose).
     * No second instance buffer. One albedo read and optional ORMH read per covered pixel.
     * Receivers outside bounds and sub-texel/thin occluders can miss shadows. No per-light map allocation.
     */
    prepareWorldShadows(
        casters,
        { bounds, maxHeight, heightStrength = 1, alphaCutoff = 0.5 } = {},
    ) {
        this._ready();
        if (!this.maxWorldSteps || !this.device.active || this.device.activeRenderTarget) {
            throw new Error(
                'World shadow preparation requires an enabled active frame before the scene target',
            );
        }
        if (!Array.isArray(casters)) {
            throw new TypeError('World shadow casters must be an array');
        }
        vector(bounds, 4, -1e12, 1e12, 'world bounds');
        range(bounds[2], 0.0001, 1e12, 'world bounds width');
        range(bounds[3], 0.0001, 1e12, 'world bounds height');
        range(maxHeight, 0.0001, 1e12, 'world maximum height');
        range(heightStrength, 0, 1, 'heightStrength');
        range(alphaCutoff, 0, 1, 'alphaCutoff');
        this.worldBounds.set(bounds);
        this.worldSettings[0] = maxHeight;
        const P = this.worldProjection;
        P.fill(0);
        P[0] = 2 / bounds[2];
        P[4] = -2 / bounds[3];
        P[6] = -1 - (2 * bounds[0]) / bounds[2];
        P[7] = 1 + (2 * bounds[1]) / bounds[3];
        P[8] = 1;
        const VALUES = this.worldCommand.uniforms;
        VALUES.u_worldHeightMax = maxHeight;
        VALUES.u_heightStrength = heightStrength;
        VALUES.u_alphaCutoff = alphaCutoff;
        this.worldFrame = -1;
        this.device.flushBatchers('worldShadowBoundary');
        this.device.bindRenderTarget(this.worldMap);
        let draws = 0;
        try {
            this.device.clear({ color: CLEAR_HEIGHT });
            if (casters.length) {
                draws = this._submit(casters, this.worldCommand, this.worldPoseCommand, true);
            }
        } finally {
            this.device.unbindRenderTarget(this.worldMap);
        }
        this.worldFrame = this.device.stats.frame;
        return draws;
    }

    _submit(instances, staticCommand, posedCommand, worldPass, unlit = false) {
        if (!this.colorAtlas || this.colorAtlas.disposed) {
            throw new Error('No live PBR material atlas');
        }
        let owner = null,
            poseDraw = null;
        if (this.gpuPoses) {
            for (const INSTANCE of instances) {
                if (INSTANCE.pose == null) {
                    continue;
                }
                const OWNER = poseRendererOf(INSTANCE.pose);
                if (!OWNER || OWNER.device !== this.device || (owner && owner !== OWNER)) {
                    throw new TypeError(
                        'One live GPU pose owner from the same device is required per PBR draw',
                    );
                }
                if (!owner) {
                    owner = OWNER;
                    poseDraw = owner.resolve(INSTANCE.pose, PROGRAM_RESOLVE);
                    if (poseDraw.kind !== 'program') {
                        throw new TypeError('GPU keyframe poses are required');
                    }
                }
            }
            owner?.flushUpdates();
        }
        if (this.restoreCount !== this.device.stats.restores) {
            this.device.uploadVertices(this.cornerBuffer, CORNERS);
            this.device.uploadIndices(this.indexBuffer, QUAD_INDICES);
            this.restoreCount = this.device.stats.restores;
        }
        const COMMAND = owner ? posedCommand : staticCommand;
        COMMAND.textures[0] = this.colorAtlas.texture;
        if (!unlit) {
            const DATA =
                this.dataAtlas && !this.dataAtlas.disposed ? this.dataAtlas : this.colorAtlas;
            COMMAND.textures[1] = DATA.texture;
            this.dataTexel[0] = 1 / DATA.width;
            this.dataTexel[1] = 1 / DATA.height;
        }
        if (owner) {
            const UNIT = unlit ? 1 : 2;
            COMMAND.textures[UNIT] = poseDraw.textures[0];
            COMMAND.textures[UNIT + 1] = poseDraw.textures[1];
            COMMAND.textures[UNIT + 2] = poseDraw.textures[2];
            const UNIFORMS = COMMAND.uniforms,
                VALUES = staticCommand.uniforms;
            UNIFORMS.u_projection = VALUES.u_projection;
            UNIFORMS.u_programWidth = poseDraw.programWidth;
            if (!unlit && this.heightLighting) {
                UNIFORMS.u_heightStrength = VALUES.u_heightStrength;
            }
            if (worldPass) {
                UNIFORMS.u_worldHeightMax = VALUES.u_worldHeightMax;
                UNIFORMS.u_alphaCutoff = VALUES.u_alphaCutoff;
            } else if (!unlit) {
                UNIFORMS.u_ambient = VALUES.u_ambient;
                UNIFORMS.u_lightCount = VALUES.u_lightCount;
                if (this.lightGrid) {
                    UNIFORMS.u_useTiles = VALUES.u_useTiles;
                }
                if (this.maxShadowSteps) {
                    UNIFORMS.u_shadowSteps = VALUES.u_shadowSteps;
                    UNIFORMS.u_shadowBias = VALUES.u_shadowBias;
                }
                if (this.maxWorldSteps) {
                    UNIFORMS.u_worldSteps = VALUES.u_worldSteps;
                }
            }
        }
        this.colorTexel[0] = 1 / this.colorAtlas.width;
        this.colorTexel[1] = 1 / this.colorAtlas.height;
        const SUBMIT_FLOATS = worldPass ? this.worldInstanceFloats : this.instanceFloats;
        let draws = 0;
        for (let start = 0; start < instances.length; start += this.maxInstances) {
            const COUNT = Math.min(this.maxInstances, instances.length - start);
            for (let i = 0; i < COUNT; i++) {
                this._write(instances[start + i], i * SUBMIT_FLOATS, owner, worldPass);
            }
            this.device.uploadVertices(
                this.instanceBuffer,
                this.staging.subarray(0, COUNT * SUBMIT_FLOATS),
            );
            COMMAND.instances = COUNT;
            this.device.draw(COMMAND);
            draws++;
        }
        return draws;
    }

    dispose() {
        if (this.disposed) {
            return;
        }
        if (this.device.active) {
            throw new Error('Dispose PBR renderer outside a frame');
        }
        this.disposed = true;
        this.materials.clear();
        for (const ATLAS of [this.colorAtlas, this.dataAtlas]) {
            if (ATLAS && !ATLAS.disposed) {
                ATLAS.dispose();
                // A lost device retains resource records for restoration; a disposed owner must not restore them.
                if (this.device.state === 'lost') {
                    this.device.deleteTexture(ATLAS.texture);
                }
            }
        }
        this.lightGrid?.dispose();
        this.lightGrid = null;
        if (this.materialTable) {
            this.device.deleteTexture(this.materialTable);
            this.materialTable = null;
            this.materialRow = null;
            this.freeMaterialRows = null;
        }
        this.device.deletePipeline(this.worldPosePipeline);
        this.device.deletePipeline(this.worldPipeline);
        if (this.worldMap) {
            this.device.deleteRenderTarget(this.worldMap);
        }
        for (const PIPELINES of this.scenePipelines.values()) {
            this.device.deletePipeline(PIPELINES.posed);
            this.device.deletePipeline(PIPELINES.static);
        }
        this.scenePipelines.clear();
        this.device.deleteVertexBuffer(this.cornerBuffer);
        this.device.deleteIndexBuffer(this.indexBuffer);
        this.device.deleteVertexBuffer(this.instanceBuffer);
        this.staging = null;
    }
}
