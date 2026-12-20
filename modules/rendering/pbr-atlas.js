import { decodeDataPng } from './data-png.js';

async function fetchAsset(url) {
    const RESPONSE = await fetch(url);
    if (!RESPONSE.ok) {
        throw new Error('PBR asset unavailable: ' + url + ' (' + RESPONSE.status + ')');
    }
    return RESPONSE;
}

async function loadColorImage(url) {
    const IMAGE = new Image();
    IMAGE.crossOrigin = 'anonymous';
    IMAGE.src = url;
    await IMAGE.decode();
    const CANVAS = document.createElement('canvas');
    CANVAS.width = IMAGE.naturalWidth;
    CANVAS.height = IMAGE.naturalHeight;
    const CONTEXT = CANVAS.getContext('2d', { willReadFrequently: true });
    CONTEXT.drawImage(IMAGE, 0, 0);
    const DATA = CONTEXT.getImageData(0, 0, CANVAS.width, CANVAS.height).data;
    return {
        image: IMAGE,
        plane: { width: CANVAS.width, height: CANVAS.height, data: new Uint8Array(DATA.buffer) },
    };
}

async function loadDataMap(url) {
    const RESPONSE = await fetchAsset(url);
    return decodeDataPng(await RESPONSE.arrayBuffer());
}

function assertAligned(plane, width, height, name) {
    if (
        !plane ||
        !Number.isSafeInteger(width) ||
        !Number.isSafeInteger(height) ||
        width < 1 ||
        height < 1 ||
        plane.width !== width ||
        plane.height !== height ||
        !(plane.data instanceof Uint8Array || plane.data instanceof Uint8ClampedArray) ||
        plane.data.length !== width * height * 4
    ) {
        throw new TypeError('PBR atlas map size or byte plane mismatch: ' + name);
    }
}

/** Decode color art normally; preserve numeric data maps byte-for-byte, including RGB under zero alpha. */
export async function loadPbrMaps({ albedo, normal, ormh, orm, height, emissive, onLoad } = {}) {
    if (!albedo || (ormh && (orm || height)) || (height && !orm)) {
        throw new TypeError('Supply albedo and either packed ORMH or split ORM/Height');
    }
    const COLOR = loadColorImage(albedo).then((result) => {
        onLoad?.('albedo');
        return result;
    });
    const DATA = Object.entries({ normal, ormh, orm, height, emissive }).filter(
        ([, url]) => url != null,
    );
    const [ALBEDO, LOADED] = await Promise.all([
        COLOR,
        Promise.all(
            DATA.map(async ([name, url]) => {
                const PLANE = await loadDataMap(url);
                onLoad?.(name);
                return [name, PLANE];
            }),
        ),
    ]);
    const MAPS = Object.fromEntries(LOADED);
    const TEXTURES = { albedo: ALBEDO.plane };
    for (const [NAME, PLANE] of LOADED) {
        assertAligned(PLANE, ALBEDO.plane.width, ALBEDO.plane.height, NAME);
    }
    for (const NAME of ['normal', 'ormh', 'emissive']) {
        if (MAPS[NAME]) {
            TEXTURES[NAME] = MAPS[NAME];
        }
    }
    if (MAPS.orm) {
        const PLANE = MAPS.orm;
        for (let i = 0; i < PLANE.data.length; i += 4) {
            PLANE.data[i + 3] = MAPS.height?.data[i] ?? 0;
        }
        TEXTURES.ormh = PLANE;
    }
    return { image: ALBEDO.image, textures: TEXTURES };
}

function objectRecord(value) {
    return value && typeof value === 'object' && !Array.isArray(value);
}

/** A validated frame registry sharing exactly one PBR material. No work is performed by get() besides lookup. */
export function createPbrAtlas(renderer, { textures, mapping, factors, image } = {}) {
    if (!objectRecord(mapping) || !objectRecord(mapping.frames) || !textures?.albedo) {
        throw new TypeError('PBR atlas requires a mapping with named frames and albedo');
    }
    const { width: WIDTH, height: HEIGHT, frames: FRAMES, keys: KEYS = {} } = mapping;
    for (const [NAME, PLANE] of Object.entries(textures)) {
        assertAligned(PLANE, WIDTH, HEIGHT, NAME);
    }
    if (!objectRecord(KEYS) || !Object.keys(FRAMES).length) {
        throw new TypeError('PBR atlas requires nonempty frames and valid aliases');
    }
    const REGISTRY = new Map();
    for (const [NAME, PART] of Object.entries(FRAMES)) {
        const FRAME = PART?.frame,
            PIVOT = PART?.pivot;
        if (
            !NAME ||
            !Array.isArray(FRAME) ||
            FRAME.length !== 4 ||
            ![...FRAME].every(Number.isSafeInteger) ||
            !Array.isArray(PIVOT) ||
            PIVOT.length !== 2 ||
            ![...PIVOT].every(Number.isFinite) ||
            FRAME[0] < 0 ||
            FRAME[1] < 0 ||
            FRAME[2] < 1 ||
            FRAME[3] < 1 ||
            FRAME[0] + FRAME[2] > WIDTH ||
            FRAME[1] + FRAME[3] > HEIGHT
        ) {
            throw new RangeError('Invalid PBR atlas frame: ' + NAME);
        }
        REGISTRY.set(NAME, {
            frame: Object.freeze([...FRAME]),
            x: -PIVOT[0],
            y: -PIVOT[1],
            width: FRAME[2],
            height: FRAME[3],
        });
    }
    // An alias may point only to a real frame, never an alias chain or another real name.
    for (const [NAME, TARGET] of Object.entries(KEYS)) {
        const VALID_TARGET = typeof TARGET === 'string' && Object.hasOwn(FRAMES, TARGET);
        if (!NAME || !VALID_TARGET || (REGISTRY.has(NAME) && NAME !== TARGET)) {
            throw new TypeError('Invalid PBR atlas alias: ' + NAME);
        }
        REGISTRY.set(NAME, REGISTRY.get(TARGET));
    }
    const MATERIAL = renderer.createMaterial({ textures, factors });
    for (const PART of new Set(REGISTRY.values())) {
        PART.material = MATERIAL;
        Object.freeze(PART);
    }
    let disposed = false;
    return Object.freeze({
        image,
        material: MATERIAL,
        names: Object.freeze([...REGISTRY.keys()]),
        get(name) {
            if (disposed || !REGISTRY.has(name)) {
                throw new Error('Unprepared PBR atlas frame: ' + name);
            }
            return REGISTRY.get(name);
        },
        dispose() {
            if (!disposed) {
                renderer.releaseMaterial(MATERIAL);
                REGISTRY.clear();
                disposed = true;
            }
        },
    });
}

export async function loadPbrAtlas(renderer, { mapping, factors, ...sources } = {}) {
    const HEADER =
        typeof mapping === 'string' || mapping instanceof URL
            ? fetchAsset(mapping)
                  .then((response) => response.json())
                  .then((result) => {
                      sources.onLoad?.('mapping');
                      return result;
                  })
            : mapping;
    const [MAPPING, MAPS] = await Promise.all([HEADER, loadPbrMaps(sources)]);
    return createPbrAtlas(renderer, { ...MAPS, mapping: MAPPING, factors });
}
