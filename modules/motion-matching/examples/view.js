import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
export function createView(canvas, onTarget) {
    const R = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
    R.setSize(1200, 900, false);
    R.shadowMap.enabled = true;
    R.shadowMap.type = THREE.PCFShadowMap;
    const WORLD = new THREE.Scene();
    WORLD.background = new THREE.Color(0xdde9e5);
    const CAM = new THREE.OrthographicCamera(-1.62, 1.62, 1.215, -1.215, 0.1, 60);
    const V = (...args) => new THREE.Vector3(...args);
    const FOCUS = V(0.2, 0.94, 0);
    let yaw = 0.6,
        pitch = 0.31,
        drag;
    function orbit() {
        CAM.position
            .set(6 * Math.sin(yaw) * Math.cos(pitch), 6 * Math.sin(pitch), 6 * Math.cos(yaw) * Math.cos(pitch))
            .add(FOCUS);
        CAM.lookAt(FOCUS);
        CAM.updateProjectionMatrix();
        CAM.updateMatrixWorld();
        render();
    }
    function render() {
        R.render(WORLD, CAM);
    }
    WORLD.add(new THREE.HemisphereLight(0xffffff, 0xb3c7cd, 2));
    const SUN = new THREE.DirectionalLight(0xfff1d8, 2.25);
    SUN.position.set(3, 6, 4);
    SUN.castShadow = true;
    SUN.shadow.mapSize.set(1024, 1024);
    SUN.shadow.normalBias = 0.012;
    WORLD.add(SUN);
    function mesh(parent, geometry, color) {
        const M = new THREE.Mesh(geometry, new THREE.MeshStandardMaterial({ color, roughness: 0.78 }));
        M.castShadow = true;
        M.receiveShadow = true;
        parent.add(M);
        return M;
    }
    const BOX = (p, x, y, z, c) => mesh(p, new RoundedBoxGeometry(x, y, z, 2, 0.025), c);
    const FLOOR = BOX(WORLD, 5.6, 0.1, 5.6, 0x51998e);
    FLOOR.position.y = -0.05;
    const GRID = new THREE.GridHelper(5.5, 11, 0x86b8ae, 0x73afa5);
    GRID.position.y = 0.003;
    WORLD.add(GRID);
    const RING = mesh(WORLD, new THREE.RingGeometry(1.49, 1.51, 96), 0xe6f2de);
    RING.rotation.x = -Math.PI / 2;
    RING.position.y = 0.006;
    RING.castShadow = false;
    const WHITE = 0xfffcf1,
        INK = 0x142c3a,
        BLUE = 0x245eb1,
        SKIN = 0xe8ad80;
    const PARTS = Array.from({ length: 15 }, (_, i) => {
        const GROUP = new THREE.Group();
        WORLD.add(GROUP);
        if (i === 0) {
            BOX(GROUP, 0.25, 0.16, 0.32, WHITE);
            BOX(GROUP, 0.27, 0.06, 0.35, INK).position.y = 0.037;
            BOX(GROUP, 0.07, 0.14, 0.06, INK).position.set(0.14, -0.013, 0);
        } else if (i === 1) {
            BOX(GROUP, 0.255, 0.44, 0.35, WHITE);
            BOX(GROUP, 0.283, 0.3, 0.365, BLUE).position.y = 0.016;
            for (const S of [-1, 1]) {
                const EDGE = BOX(GROUP, 0.036, 0.17, 0.04, INK);
                EDGE.position.set(0.133, 0.165, 0.05 * S);
                EDGE.rotation.x = S * 0.55;
            }
        } else if (i === 2) {
            BOX(GROUP, 0.225, 0.247, 0.214, SKIN);
            BOX(GROUP, 0.237, 0.103, 0.231, INK).position.set(-0.01, 0.099, 0);
            for (const S of [-1, 1]) {
                BOX(GROUP, 0.025, 0.031, 0.024, INK).position.set(0.109, 0.015, 0.053 * S);
            }
        } else if (i === 5 || i === 8) {
            BOX(GROUP, 0.115, 0.24, 0.127, i === 5 ? 0xff8248 : INK);
            BOX(GROUP, 0.118, 0.068, 0.13, WHITE).position.y = -0.036;
        } else if (i === 11 || i === 14) {
            BOX(GROUP, 0.13, 0.155, 0.13, BLUE);
        } else {
            const LEG = i < 9;
            const WIDTH = LEG ? (i === 3 || i === 6 ? 0.163 : 0.126) : 0.109;
            BOX(GROUP, WIDTH, LEG ? 0.481 : i === 9 || i === 12 ? 0.294 : 0.264, WIDTH, WHITE);
        }
        return GROUP;
    });
    const PAD = mesh(WORLD, new THREE.SphereGeometry(0.11, 32, 20), 0xff5739);
    const BAND = mesh(PAD, new THREE.TorusGeometry(0.112, 0.009, 10, 48), 0xffebae);
    BAND.rotation.y = 0.9;
    const CENTER = mesh(WORLD, new THREE.SphereGeometry(0.035), 0xffd855);
    const TRACKS = [0xffce55, 0x102e45].map((color) => {
        const LINE = new THREE.Line(
            new THREE.BufferGeometry(),
            new THREE.LineBasicMaterial({ color, depthTest: false, transparent: true }),
        );
        LINE.frustumCulled = false;
        WORLD.add(LINE);
        return LINE;
    });
    let current;
    function show(result, i, trace) {
        const FRAME = result.frames[i];
        if (current !== result) {
            current = result;
            PAD.position.copy(result.target);
            PAD.position.y += result.height;
            for (const [J, KEY] of ['aim', 'foot'].entries()) {
                const LINE = TRACKS[J];
                LINE.geometry.dispose();
                LINE.geometry = new THREE.BufferGeometry().setFromPoints(
                    result.frames.map((f) => V(f[KEY].x, f[KEY].y + result.height, f[KEY].z)),
                );
            }
        }
        TRACKS[0].visible = TRACKS[1].visible = trace;
        TRACKS[1].geometry.setDrawRange(0, i + 1);
        CENTER.visible = trace;
        CENTER.position.copy(FRAME.com);
        PARTS.forEach((part, j) => {
            part.position.copy(FRAME.parts[j].p);
            part.quaternion.copy(FRAME.parts[j].q);
        });
        PAD.material.color.setHex(FRAME.hit ? 0x49ed92 : 0xff5739);
        render();
    }
    canvas.onpointerdown = (e) => {
        canvas.setPointerCapture(e.pointerId);
        drag = { id: e.pointerId, x: e.clientX, y: e.clientY, yaw, pitch, moved: false };
    };
    canvas.onpointermove = (e) => {
        if (drag?.id !== e.pointerId) {
            return;
        }
        const DX = e.clientX - drag.x,
            DY = e.clientY - drag.y;
        if (Math.hypot(DX, DY) > 4) {
            drag.moved = true;
        }
        if (drag.moved) {
            yaw = drag.yaw - DX * 0.009;
            pitch = Math.max(0.04, Math.min(1.49, drag.pitch + DY * 0.009));
            orbit();
        }
    };
    canvas.onpointercancel = () => {
        drag = null;
    };
    canvas.onpointerup = (e) => {
        if (drag?.id !== e.pointerId) {
            return;
        }
        const TAP = !drag.moved;
        drag = null;
        if (!TAP || !current) {
            return;
        }
        const B = canvas.getBoundingClientRect(),
            RAY = new THREE.Raycaster();
        RAY.setFromCamera(
            { x: (2 * (e.clientX - B.left)) / B.width - 1, y: 1 - (2 * (e.clientY - B.top)) / B.height },
            CAM,
        );
        const D = RAY.ray.direction;
        const N = Math.abs(D.y) > 0.85 ? V(0, 1, 0) : Math.abs(D.z) > 0.35 ? V(0, 0, 1) : V(1, 0, 0);
        const P = RAY.ray.intersectPlane(new THREE.Plane().setFromNormalAndCoplanarPoint(N, PAD.position), V());
        if (P) {
            onTarget({ x: P.x, y: P.y - current.height, z: THREE.MathUtils.clamp(P.z, -0.45, 0.45) });
        }
    };
    function zoom(factor) {
        CAM.zoom = THREE.MathUtils.clamp(CAM.zoom * factor, 0.7, 2);
        orbit();
    }
    canvas.onwheel = (e) => {
        e.preventDefault();
        zoom(e.deltaY > 0 ? 0.9 : 1.1);
    };
    orbit();
    return {
        show,
        zoom,
        angle: (a, b) => {
            yaw = a;
            pitch = b;
            CAM.zoom = 1;
            orbit();
        },
    };
}
