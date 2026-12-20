// Procedural example art only. Raw byte planes preserve ORMH height even when A=0.
const SIZE = 96;

function plane(size) {
    return { width: size, height: size, data: new Uint8Array(size * size * 4) };
}

function clamp(value) {
    return Math.max(0, Math.min(1, value));
}

function byte(value) {
    return Math.round(clamp(value) * 255);
}

function smooth(a, b, value) {
    const T = clamp((value - a) / (b - a));
    return T * T * (3 - 2 * T);
}

function heightAt(kind, x, y) {
    if (kind === 'floor') {
        const GX = Math.abs(x * 4 - Math.round(x * 4)),
            GY = Math.abs(y * 4 - Math.round(y * 4));
        return 0.14 * smooth(0.015, 0.09, Math.min(GX, GY));
    }
    const R = Math.hypot(x, y);
    if (R >= 0.95) {
        return 0;
    }
    const DOME = Math.sqrt(Math.max(0, 1 - (R / 0.95) ** 2));
    if (kind === 'ceramic') {
        return 0.72 * DOME + 0.045 * Math.cos(36 * x) * smooth(0.92, 0.7, R);
    }
    if (kind === 'metal') {
        return 0.4 * DOME + 0.1 * Math.cos(48 * R) * smooth(0.92, 0.65, R);
    }
    return 0.32 * DOME + 0.13 * smooth(0.82, 0.7, R) * smooth(0.45, 0.5, R);
}

export function makePbrMaps(kind) {
    const MAPS = {
        albedo: plane(SIZE),
        normal: plane(SIZE),
        ormh: plane(SIZE),
        emissive: plane(SIZE),
    };
    const STEP = 2 / SIZE;
    for (let y = 0; y < SIZE; y++) {
        for (let x = 0; x < SIZE; x++) {
            const U = ((x + 0.5) / SIZE) * 2 - 1,
                V = ((y + 0.5) / SIZE) * 2 - 1,
                R = Math.hypot(U, V),
                H = heightAt(kind, U, V),
                DX = (heightAt(kind, U + STEP, V) - heightAt(kind, U - STEP, V)) / (2 * STEP),
                DY = (heightAt(kind, U, V + STEP) - heightAt(kind, U, V - STEP)) / (2 * STEP),
                LEN = Math.hypot(DX, DY, 1),
                I = (y * SIZE + x) * 4;
            let red,
                green,
                blue,
                alpha = 1,
                rough = 0.82,
                metal = 0,
                ao,
                emission = 0;
            if (kind === 'floor') {
                const GROUT = smooth(0, 0.12, H),
                    TILE = (Math.floor(U * 4) + Math.floor(V * 4)) % 2 === 0 ? 1 : 0.88;
                red = (0.12 + 0.15 * GROUT) * TILE;
                green = (0.16 + 0.17 * GROUT) * TILE;
                blue = (0.19 + 0.18 * GROUT) * TILE;
                ao = 0.55 + 0.45 * GROUT;
            } else {
                alpha = smooth(0.95, 0.925, R);
                ao = 0.68 + 0.32 * smooth(0.94, 0.68, R);
                if (kind === 'ceramic') {
                    const STRIPE = 0.91 + 0.09 * Math.cos(36 * U);
                    red = 0.89 * STRIPE;
                    green = 0.37 * STRIPE;
                    blue = 0.2 * STRIPE;
                    rough = 0.57;
                } else if (kind === 'metal') {
                    const RING = 0.9 + 0.1 * Math.cos(48 * R);
                    red = 0.97 * RING;
                    green = 0.66 * RING;
                    blue = 0.28 * RING;
                    rough = 0.28 + 0.18 * (0.5 + 0.5 * Math.cos(48 * R));
                    metal = 0.78;
                } else {
                    const RING = Math.abs(R - 0.67) < 0.035,
                        TRACE = Math.min(Math.abs(U), Math.abs(V)) < 0.045 && R < 0.5;
                    red = 0.15;
                    green = 0.22;
                    blue = 0.27;
                    rough = 0.38;
                    metal = 0.25;
                    if (RING || TRACE) {
                        emission = 1;
                    }
                }
            }
            MAPS.albedo.data.set([byte(red), byte(green), byte(blue), byte(alpha)], I);
            MAPS.normal.data.set(
                [byte(0.5 - DX / LEN / 2), byte(0.5 + DY / LEN / 2), byte(0.5 + 0.5 / LEN), 255],
                I,
            );
            MAPS.ormh.data.set([byte(ao), byte(rough), byte(metal), byte(H)], I);
            MAPS.emissive.data.set(
                [byte(emission * 0.12), byte(emission * 0.95), byte(emission), 255],
                I,
            );
        }
    }
    return MAPS;
}

// Visualize data channels as opaque RGB; never round-trip material maps through Canvas2D.
export function showPbrMaps(maps) {
    for (const NAME of ['albedo', 'normal', 'ormh', 'height', 'emissive']) {
        const CANVAS = document.querySelector('#pbr-map-' + NAME),
            MAP = maps[NAME === 'height' ? 'ormh' : NAME],
            PIXELS = new Uint8ClampedArray(MAP.data);
        if (NAME !== 'albedo') {
            for (let i = 0; i < PIXELS.length; i += 4) {
                if (NAME === 'height') {
                    PIXELS[i] = PIXELS[i + 1] = PIXELS[i + 2] = PIXELS[i + 3];
                }
                PIXELS[i + 3] = 255;
            }
        }
        CANVAS.getContext('2d').putImageData(new ImageData(PIXELS, MAP.width, MAP.height), 0, 0);
    }
}

// Example-only studio reflection maps. Both levels are baked once; never blur at runtime.
export function makePbrEnvironment() {
    function map(blurred) {
        const WIDTH = 128,
            HEIGHT = 64,
            DATA = new Uint8Array(WIDTH * HEIGHT * 4);
        for (let y = 0; y < HEIGHT; y++) {
            for (let x = 0; x < WIDTH; x++) {
                const U = (x + 0.5) / WIDTH,
                    V = (y + 0.5) / HEIGHT,
                    SKY = 1 - smooth(0.38, 0.78, V),
                    WINDOW = blurred
                        ? Math.exp(-((U - 0.46) ** 2 + (V - 0.35) ** 2) / 0.045)
                        : smooth(0.17, 0.08, Math.abs(U - 0.46)) *
                          smooth(0.22, 0.16, Math.abs(V - 0.35)),
                    I = (y * WIDTH + x) * 4;
                DATA[I] = byte(0.16 + SKY * 0.38 + WINDOW * 0.46);
                DATA[I + 1] = byte(0.12 + SKY * 0.48 + WINDOW * 0.4);
                DATA[I + 2] = byte(0.12 + SKY * 0.66 + WINDOW * 0.22);
                DATA[I + 3] = 255;
            }
        }
        return { width: WIDTH, height: HEIGHT, data: DATA };
    }
    return { reflection: map(false), blurred: map(true), diffuse: [0.16, 0.21, 0.3] };
}
