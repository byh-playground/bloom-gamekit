import * as T from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';

class MotionMatchingScene {
    static panorama() {
        const C = document.createElement('canvas');
        C.width = 2048;
        C.height = 768;
        const G = C.getContext('2d');
        const SKY = G.createLinearGradient(0, 0, 0, 670);
        SKY.addColorStop(0, '#69c3db');
        SKY.addColorStop(0.46, '#ffe1ab');
        SKY.addColorStop(1, '#ff9978');
        G.fillStyle = SKY;
        G.fillRect(0, 0, 2048, 768);
        function ellipse(x, y, w, h, color) {
            G.fillStyle = color;
            G.beginPath();
            G.ellipse(x, y, w, h, 0, 0, TAU);
            G.fill();
        }
        ellipse(1190, 355, 104, 104, '#fff3bd55');
        ellipse(1190, 355, 87, 87, '#fffbd6');
        for (let i = 0; i < 37; i++) {
            const X = (i * 397) % 2030,
                Y = 212 + ((i * 101) % 198);
            ellipse(X, Y, 26 + (i % 6) * 15, 3 + (i % 4), '#fffce1a8');
        }
        for (const [I, COLOR] of ['#d2a6a2', '#a28899', '#686e8b', '#405871'].entries()) {
            G.fillStyle = COLOR;
            G.beginPath();
            G.moveTo(0, 768);
            for (let x = 0; x <= 2080; x += 14) {
                const Y =
                    447 +
                    I * 76 +
                    Math.sin(0.014 * x + I * 2) * 59 +
                    Math.cos(0.028 * x + I) * 22 +
                    Math.sin(0.002 * x) * 40;
                G.lineTo(x, Y + Math.sin(x) * 6);
            }
            G.lineTo(2048, 768);
            G.fill();
        }
        for (const X of [610, 1500]) {
            for (let i = 0; i < 4; i++) {
                const Y = 560 - i * 37,
                    W = 90 - 11 * i;
                G.fillStyle = '#505773';
                G.fillRect(X - W * 0.54, Y, W * 1.08, 47);
                G.beginPath();
                G.moveTo(X - W, Y - 8);
                G.quadraticCurveTo(X - W * 0.5, Y + 2, X, Y - 39);
                G.quadraticCurveTo(X + W * 0.5, Y + 2, X + W, Y - 8);
                G.lineTo(X + W * 0.73, Y + 7);
                G.lineTo(X - W * 0.73, Y + 7);
                G.fill();
                for (let j = -2; j <= 2; j++) {
                    G.fillStyle = '#fece84';
                    G.fillRect(X + j * W * 0.17 - 2, Y + 9, 4, 8);
                }
            }
            G.fillStyle = '#505773';
            G.fillRect(X - 2, 381, 4, 49);
        }
        for (let i = 0; i < 9; i++) {
            const X = 825 + i * 26,
                Y = 326 + Math.sin(i) * 25 + i * 4;
            G.strokeStyle = '#715974';
            G.lineWidth = 2;
            G.beginPath();
            G.moveTo(X - 9, Y - 3);
            G.lineTo(X, Y);
            G.lineTo(X + 8, Y - 6);
            G.stroke();
        }
        const MAP = new T.CanvasTexture(C);
        MAP.colorSpace = T.SRGBColorSpace;
        return MAP;
    }
}

const TAU = Math.PI * 2;

export function createScene(canvas, ...args) {
    return new DojangScene().open(canvas, ...args);
}
class DojangScene {
    #r;
    #scene;
    #cam;
    #materials;
    #bag;
    #parts;
    #circle;
    #shadow;
    #sparks;
    #ray;
    #focus;
    #impact;
    #point;
    #seen;
    open(canvas) {
        const OWNER = this;

        this.#r = new T.WebGLRenderer({ canvas, antialias: true, alpha: false });
        this.#r.shadowMap.enabled = true;
        this.#r.shadowMap.type = T.PCFShadowMap;
        this.#scene = new T.Scene();
        this.#cam = new T.OrthographicCamera(-4, 4, 2, -2, 0.1, 65);
        this.#scene.background = new T.Color(0xffd697);
        this.#scene.add(new T.HemisphereLight(0xfff9e9, 0xcabbb6, 1.95));
        const LIGHT = new T.DirectionalLight(0xffe7bc, 2.35);
        LIGHT.position.set(3.5, 7, -3);
        LIGHT.castShadow = true;
        Object.assign(LIGHT.shadow.camera, { left: -5, right: 5, top: 5, bottom: -5, near: 0.1, far: 18 });
        LIGHT.shadow.mapSize.set(1024, 1024);
        LIGHT.shadow.normalBias = 0.012;
        this.#scene.add(LIGHT);
        const FILL = new T.DirectionalLight(0xd8eeff, 1.2);
        FILL.position.set(-4, 5, 5);
        this.#scene.add(FILL);
        this.#materials = new Map();

        const INK = 0x142443;
        const WHITE = 0xfff6df;
        const BLUE = 0x1461bb;
        const RED = 0xdc3929;
        const GOLD = 0xffca54;
        this.#mesh(
            this.#scene,
            new T.PlaneGeometry(25.6, 9.6),
            new T.MeshBasicMaterial({ map: MotionMatchingScene.panorama() }),
            0,
            2.98,
            -6.8,
        );
        this.#box(this.#scene, 24, 0.16, 16, 0xb56a46, 0, -0.09, 0);
        for (let i = -17; i <= 17; i++) {
            this.#box(this.#scene, 0.012, 0.005, 13, 0x663733, i * 0.5, -0.007, 0);
        }
        for (const X of [-8, -6, -4, -2, 2, 4, 6, 8]) {
            this.#box(this.#scene, 0.21, 6, 0.27, 0x743232, X, 2.3, -4.5);
            this.#box(this.#scene, 0.09, 4, 0.025, 0xbc5c36, X + 0.035, 2, -4.34);
            this.#box(this.#scene, 0.34, 0.64, 0.4, 0x222039, X, 0.3, -4.5);
            this.#box(this.#scene, 0.37, 0.08, 0.41, 0xe6a052, X, 0.63, -4.5);
            this.#box(this.#scene, 0.8, 0.18, 0.55, 0x543235, X, 3.73, -4.5);
        }
        for (let i = -38; i <= 38; i++) {
            this.#box(this.#scene, 0.055, 0.71, 0.085, 0x863d35, i * 0.23, 0.34, -4.72);
        }
        for (const Y of [0.1, 0.64, 0.76, 3.94, 4.24]) {
            this.#box(this.#scene, 22, Y > 3 ? 0.25 : 0.105, 0.2, 0x662936, 0, Y, -4.65);
        }
        this.#box(this.#scene, 22, 0.045, 0.19, 0xef9c56, 0, 0.826, -4.65);
        this.#box(this.#scene, 22, 4, 1, 0x252133, 0, 6.29, -4.6);
        for (const S of [-1, 1]) {
            for (const X of [2.7, 5.15]) {
                this.#box(this.#scene, 0.018, 1.2, 0.018, INK, X * S, 3.51, -4.12);
                this.#disc(this.#scene, 0.166, 0.166, 0.4, 14, 0xff5927, X * S, 2.88, -4.12);
                for (const Y of [2.67, 3.09]) {
                    this.#disc(this.#scene, 0.135, 0.135, 0.056, 14, 0x352438, X * S, Y, -4.12);
                }
                for (let j = 0; j < 5; j++) {
                    this.#disc(this.#scene, 0.168, 0.168, 0.012, 14, 0xffb030, X * S, 2.72 + j * 0.077, -4.12);
                }
                this.#box(this.#scene, 0.04, 0.14, 0.04, GOLD, X * S, 2.56, -4.12);
            }
            for (let j = 0; j < 3; j++) {
                const X = S * (3.45 + j * 1.2);
                for (let i = 0; i < 25; i++) {
                    const H = 0.16 + (0.5 + 0.5 * Math.sin(i * 48 + j)) * 1.38;
                    this.#mesh(
                        this.#scene,
                        new T.IcosahedronGeometry(0.45 + (i % 4) * 0.08, 0),
                        [0x294357, 0x344e52, 0x486b5e, 0x6c8663][i % 4],
                        X + Math.cos(i * 144) * 0.64,
                        H,
                        -5.45 + Math.sin(i) * 0.3,
                    );
                }
            }
        }
        const MAT = this.#disc(this.#scene, 4.62, 4.62, 0.054, 8, 0x164567, 0, -0.024, 0);
        MAT.rotation.y = Math.PI / 8;
        for (const [RADIUS, COLOR, Y] of [
            [4.38, 0xf46947, 0.004],
            [3.86, WHITE, 0.006],
            [3.8, 0x318492, 0.008],
        ]) {
            this.#disc(this.#scene, RADIUS, RADIUS, 0.003, 8, COLOR, 0, Y, 0).rotation.y = Math.PI / 8;
        }
        for (let i = -5; i <= 5; i++) {
            const LEN = Math.min(7, 2 * (4.96 - Math.abs(i) * 0.64));
            this.#box(this.#scene, LEN, 0.001, 0.008, 0x287581, 0, 0.0105, i * 0.64);
            this.#box(this.#scene, 0.008, 0.001, LEN, 0x287581, i * 0.64, 0.0105, 0);
        }

        this.#ring(this.#scene, 1.81, 0.025, 0x9dd0bf, 0, 0.013, 0);
        for (const X of [-1.53, 1.53]) {
            this.#box(this.#scene, 0.055, 0.002, 0.54, WHITE, X, 0.013, 0);
        }
        this.#bag = new T.Group();
        this.#scene.add(this.#bag);
        const SHELL = this.#disc(this.#bag, 0.26, 0.26, 1.6, 40, RED, 0, 0, 0);
        SHELL.castShadow = true;
        for (const S of [-1, 1]) {
            this.#disc(this.#bag, 0.267, 0.267, 0.11, 40, INK, 0, 0.75 * S, 0);
            this.#disc(this.#bag, 0.268, 0.268, 0.019, 40, GOLD, 0, 0.674 * S, 0);
        }
        for (const Y of [-0.46, 0, 0.46]) {
            this.#disc(this.#bag, 0.266, 0.266, 0.32, 40, 0xf24c31, 0, Y, 0);
            for (const X of [0, Math.PI, -Math.PI / 2, Math.PI / 2]) {
                const BADGE = this.#mesh(
                    this.#bag,
                    new T.RingGeometry(0.073, 0.095, 28),
                    new T.MeshBasicMaterial({ color: WHITE }),
                    Math.sin(X) * 0.268,
                    Y,
                    Math.cos(X) * 0.268,
                );
                BADGE.rotation.y = X;
            }
        }
        this.#disc(this.#bag, 0.078, 0.078, 0.47, 24, INK, 0, -1, 0);
        this.#disc(this.#scene, 0.27, 0.39, 0.17, 32, 0x12233a, 0.58, 0.102, 0);
        this.#disc(this.#scene, 0.29, 0.31, 0.035, 32, RED, 0.58, 0.18, 0);
        this.#parts = Array.from({ length: 15 }, (_, i) => {
            const P = new T.Group();
            this.#scene.add(P);
            function part(w, h, d, c, x = 0, y = 0, z = 0, r = 0.026) {
                return OWNER.#box(P, w, h, d, c, x, y, z, r);
            }
            if (i === 0) {
                part(0.255, 0.19, 0.35, WHITE);
                part(0.29, 0.068, 0.37, INK, 0, 0.034);
                part(0.07, 0.12, 0.06, INK, 0.15, -0.02);
                for (const S of [-1, 1]) {
                    part(0.035, 0.18, 0.052, INK, 0.154, -0.068, 0.055 * S).rotation.x = -0.4 * S;
                }
            } else if (i === 1) {
                part(0.28, 0.46, 0.38, WHITE);
                part(0.308, 0.332, 0.4, BLUE, 0, 0.004);
                for (const S of [-1, 1]) {
                    part(0.036, 0.18, 0.04, INK, 0.15, 0.16, 0.055 * S).rotation.x = 0.58 * S;
                    part(0.15, 0.14, 0.022, 0x328eed, 0, 0.04, 0.196 * S);
                    for (let j = -1; j <= 1; j++) {
                        part(0.022, 0.064, 0.009, WHITE, 0.04 * j, 0.04, 0.21 * S, 0.003);
                    }
                }
            } else if (i === 2) {
                part(0.26, 0.276, 0.255, 0xffbb84, 0.02, 0, 0, 0.06);
                part(0.29, 0.155, 0.3, 0x182039, -0.008, 0.115, 0, 0.045);
                part(0.16, 0.19, 0.28, 0x182039, -0.065, 0.024);
                part(0.294, 0.046, 0.31, BLUE, 0, 0.076);
                for (const S of [-1, 1]) {
                    part(0.032, 0.045, 0.033, 0x231a28, 0.137, 0.009, 0.073 * S);
                    part(0.072, 0.019, 0.035, 0x231a28, 0.122, 0.045, 0.078 * S).rotation.z = -0.19;
                    part(0.063, 0.071, 0.04, 0xfd9768, 0.016, -0.016, 0.128 * S);
                }
            } else if (i === 5 || i === 8) {
                part(0.118, 0.243, 0.143, INK);
                part(0.121, 0.148, 0.148, BLUE, 0, 0.035);
                part(0.12, 0.04, 0.151, WHITE, 0, -0.03);
            } else if (i === 11 || i === 14) {
                part(0.152, 0.167, 0.152, BLUE);
                part(0.158, 0.05, 0.158, INK, 0, 0.05);
            } else {
                const LEG = i < 9,
                    W = LEG ? (i === 3 || i === 6 ? 0.187 : 0.155) : 0.136;
                part(W, LEG ? 0.489 : i === 9 || i === 12 ? 0.303 : 0.266, W, WHITE);
                if ([4, 7, 10, 13].includes(i)) {
                    part(W + 0.008, 0.045, W + 0.008, BLUE, 0, LEG ? -0.19 : -0.102);
                }
            }
            return P;
        });
        this.#circle = this.#ring(this.#scene, 0.46, 0.027, new T.MeshBasicMaterial({ color: 0x87fff0 }), 0, 0.022, 0);
        this.#shadow = this.#mesh(
            this.#scene,
            new T.CircleGeometry(0.41, 32),
            new T.MeshBasicMaterial({ color: INK, transparent: true, opacity: 0.28 }),
            0,
            0.018,
            0,
        );
        this.#shadow.rotation.x = -Math.PI / 2;
        this.#sparks = Array.from({ length: 14 }, () =>
            this.#mesh(this.#scene, new T.OctahedronGeometry(0.042), new T.MeshBasicMaterial({ color: GOLD })),
        );
        this.#ray = new T.Raycaster();
        this.#focus = new T.Vector3();
        this.#impact = -10;
        this.#point = new T.Vector3();
        this.#seen = 0;

        this.#resize();
        window.addEventListener('resize', this.#resize);

        return { paint: this.#paint, project: this.#project, target: this.#target };
    }
    #mesh(parent, geo, color, x = 0, y = 0, z = 0, cast = false) {
        if (typeof color === 'number' && !this.#materials.has(color)) {
            this.#materials.set(color, new T.MeshStandardMaterial({ color, roughness: 0.83 }));
        }
        const M = new T.Mesh(geo, typeof color === 'number' ? this.#materials.get(color) : color);
        M.position.set(x, y, z);
        M.castShadow = cast;
        M.receiveShadow = true;
        parent.add(M);
        return M;
    }
    #box(p, w, h, d, c, x = 0, y = 0, z = 0, r = 0) {
        return this.#mesh(p, r ? new RoundedBoxGeometry(w, h, d, 2, r) : new T.BoxGeometry(w, h, d), c, x, y, z, !!r);
    }
    #disc(p, a, b, h, n, c, x, y, z) {
        return this.#mesh(p, new T.CylinderGeometry(a, b, h, n), c, x, y, z);
    }
    #ring(parent, r, width, color, x, y, z) {
        const M = this.#mesh(parent, new T.RingGeometry(r - width, r, 96), color, x, y, z);
        M.rotation.x = -Math.PI / 2;
        return M;
    }
    #resize = () => {
        const ASPECT = innerWidth / innerHeight;
        const H = Math.max(4.28, 3.94 / ASPECT);
        this.#cam.top = H / 2;
        this.#cam.bottom = -H / 2;
        this.#cam.right = (H * ASPECT) / 2;
        this.#cam.left = -this.#cam.right;
        this.#cam.updateProjectionMatrix();
        this.#r.setPixelRatio(Math.min(devicePixelRatio, 1.6));
        this.#r.setSize(innerWidth, innerHeight, false);
    };
    #paint = (f) => {
        const [X, Y, Z] = f.root;
        if (f.hits !== this.#seen && f.last?.impact) {
            this.#impact = f.clock;
            this.#point = new T.Vector3().copy(f.last.impact);
            this.#seen = f.hits;
        }
        if (!f.hits) {
            this.#impact = -10;
            this.#seen = 0;
        }
        const AGE = f.clock - this.#impact;
        this.#sparks.forEach((m, i) => {
            m.visible = AGE < 0.28;
            if (m.visible) {
                const A = (i * TAU) / this.#sparks.length;
                m.position
                    .copy(this.#point)
                    .addScaledVector(new T.Vector3(Math.cos(A), Math.sin(A), 0.38), 0.08 + AGE * 1.65);
                m.scale.set(3, 1, 1).multiplyScalar(1 - AGE / 0.28);
                m.rotation.z = A;
            }
        });
        this.#focus.set((X + 0.55) * 0.66, 1.14 + Y * 0.43, Z * 0.77);
        this.#cam.position.copy(this.#focus).add(new T.Vector3(0, 3.3, 10));
        this.#cam.lookAt(this.#focus);
        this.#cam.updateMatrixWorld();
        this.#circle.position.set(X, 0.022, Z);
        this.#shadow.position.set(X, 0.018, Z);
        this.#shadow.material.opacity = 0.29 - Y * 0.2;
        this.#bag.position.copy(f.bag);
        this.#parts.forEach((p, i) => {
            p.position.copy(f.parts[i][0]);
            p.quaternion.copy(f.parts[i][1]);
        });
        this.#r.render(this.#scene, this.#cam);
    };
    #project = (p) => {
        const N = new T.Vector3().copy(p).project(this.#cam);
        return [((N.x + 1) * innerWidth) / 2, ((1 - N.y) * innerHeight) / 2];
    };
    #target = (x, y, f) => {
        this.#ray.setFromCamera(new T.Vector2((2 * x) / innerWidth - 1, 1 - (2 * y) / innerHeight), this.#cam);
        const BAG_POINT = this.#ray.ray.intersectPlane(
            new T.Plane(new T.Vector3(0, 0, 1), -(f.bag.z + 0.26)),
            new T.Vector3(),
        );
        if (Math.abs(BAG_POINT.x - f.bag.x) < 0.32 && Math.abs(BAG_POINT.y - f.bag.y) < 0.87) {
            const TOWARD = new T.Vector3(f.root[0] - f.bag.x, 0, f.root[2] - f.bag.z).normalize();
            return new T.Vector3(f.bag.x, BAG_POINT.y, f.bag.z).addScaledVector(TOWARD, 0.252);
        }
        return this.#ray.ray.intersectPlane(new T.Plane(new T.Vector3(0, 0, 1), -f.root[2]), new T.Vector3());
    };
}
