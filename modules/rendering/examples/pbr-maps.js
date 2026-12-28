// Procedural example art only. Raw byte planes preserve ORMH height even when A=0.

class PbrMaps {
    static plane(size) {
        return { width: size, height: size, data: new Uint8Array(size * size * 4) };
    }

    static clamp(value) {
        return Math.max(0, Math.min(1, value));
    }

    static byte(value) {
        return Math.round(PbrMaps.clamp(value) * 255);
    }

    static smooth(a, b, value) {
        const T = PbrMaps.clamp((value - a) / (b - a));
        return T * T * (3 - 2 * T);
    }

    static heightAt(kind, x, y) {
        if (kind === 'floor') {
            const GX = Math.abs(x * 4 - Math.round(x * 4)),
                GY = Math.abs(y * 4 - Math.round(y * 4));
            return 0.14 * PbrMaps.smooth(0.015, 0.09, Math.min(GX, GY));
        }
        const R = Math.hypot(x, y);
        if (R >= 0.95) {
            return 0;
        }
        const DOME = Math.sqrt(Math.max(0, 1 - (R / 0.95) ** 2));
        if (kind === 'ceramic') {
            return 0.72 * DOME + 0.045 * Math.cos(36 * x) * PbrMaps.smooth(0.92, 0.7, R);
        }
        if (kind === 'metal') {
            return 0.4 * DOME + 0.1 * Math.cos(48 * R) * PbrMaps.smooth(0.92, 0.65, R);
        }
        return 0.32 * DOME + 0.13 * PbrMaps.smooth(0.82, 0.7, R) * PbrMaps.smooth(0.45, 0.5, R);
    }

    static makePbrMaps(kind) {
        const MAPS = {
            albedo: PbrMaps.plane(SIZE),
            normal: PbrMaps.plane(SIZE),
            ormh: PbrMaps.plane(SIZE),
            emissive: PbrMaps.plane(SIZE),
        };
        const STEP = 2 / SIZE;
        for (let y = 0; y < SIZE; y++) {
            for (let x = 0; x < SIZE; x++) {
                const U = ((x + 0.5) / SIZE) * 2 - 1,
                    V = ((y + 0.5) / SIZE) * 2 - 1,
                    R = Math.hypot(U, V),
                    H = PbrMaps.heightAt(kind, U, V),
                    DX = (PbrMaps.heightAt(kind, U + STEP, V) - PbrMaps.heightAt(kind, U - STEP, V)) / (2 * STEP),
                    DY = (PbrMaps.heightAt(kind, U, V + STEP) - PbrMaps.heightAt(kind, U, V - STEP)) / (2 * STEP),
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
                    const GROUT = PbrMaps.smooth(0, 0.12, H),
                        TILE = (Math.floor(U * 4) + Math.floor(V * 4)) % 2 === 0 ? 1 : 0.88;
                    red = (0.12 + 0.15 * GROUT) * TILE;
                    green = (0.16 + 0.17 * GROUT) * TILE;
                    blue = (0.19 + 0.18 * GROUT) * TILE;
                    ao = 0.55 + 0.45 * GROUT;
                } else {
                    alpha = PbrMaps.smooth(0.95, 0.925, R);
                    ao = 0.68 + 0.32 * PbrMaps.smooth(0.94, 0.68, R);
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
                MAPS.albedo.data.set(
                    [PbrMaps.byte(red), PbrMaps.byte(green), PbrMaps.byte(blue), PbrMaps.byte(alpha)],
                    I,
                );
                MAPS.normal.data.set(
                    [
                        PbrMaps.byte(0.5 - DX / LEN / 2),
                        PbrMaps.byte(0.5 + DY / LEN / 2),
                        PbrMaps.byte(0.5 + 0.5 / LEN),
                        255,
                    ],
                    I,
                );
                MAPS.ormh.data.set([PbrMaps.byte(ao), PbrMaps.byte(rough), PbrMaps.byte(metal), PbrMaps.byte(H)], I);
                MAPS.emissive.data.set(
                    [PbrMaps.byte(emission * 0.12), PbrMaps.byte(emission * 0.95), PbrMaps.byte(emission), 255],
                    I,
                );
            }
        }
        return MAPS;
    }

    // Visualize data channels as opaque RGB; never round-trip material maps through Canvas2D.
    static showPbrMaps(maps) {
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
    static makePbrEnvironment() {
        function map(blurred) {
            const WIDTH = 128,
                HEIGHT = 64,
                DATA = new Uint8Array(WIDTH * HEIGHT * 4);
            for (let y = 0; y < HEIGHT; y++) {
                for (let x = 0; x < WIDTH; x++) {
                    const U = (x + 0.5) / WIDTH,
                        V = (y + 0.5) / HEIGHT,
                        SKY = 1 - PbrMaps.smooth(0.38, 0.78, V),
                        WINDOW = blurred
                            ? Math.exp(-((U - 0.46) ** 2 + (V - 0.35) ** 2) / 0.045)
                            : PbrMaps.smooth(0.17, 0.08, Math.abs(U - 0.46)) *
                              PbrMaps.smooth(0.22, 0.16, Math.abs(V - 0.35)),
                        I = (y * WIDTH + x) * 4;
                    DATA[I] = PbrMaps.byte(0.16 + SKY * 0.38 + WINDOW * 0.46);
                    DATA[I + 1] = PbrMaps.byte(0.12 + SKY * 0.48 + WINDOW * 0.4);
                    DATA[I + 2] = PbrMaps.byte(0.12 + SKY * 0.66 + WINDOW * 0.22);
                    DATA[I + 3] = 255;
                }
            }
            return { width: WIDTH, height: HEIGHT, data: DATA };
        }
        return { reflection: map(false), blurred: map(true), diffuse: [0.16, 0.21, 0.3] };
    }
}
const MAKE_PBR_MAPS = PbrMaps.makePbrMaps;
const SHOW_PBR_MAPS = PbrMaps.showPbrMaps;
const MAKE_PBR_ENVIRONMENT = PbrMaps.makePbrEnvironment;
export { MAKE_PBR_MAPS as makePbrMaps, SHOW_PBR_MAPS as showPbrMaps, MAKE_PBR_ENVIRONMENT as makePbrEnvironment };
const SIZE = 96;
