// three-kit 고정 시나리오(Node, GPU 없음): 게임이 만드는 그대로 배포물(dist/three-kit.js)에 저장소의 three.js(devDependencies)를
// 넘겨, (1) PartList로 물체 셋(그중 하나는 거울)을 RigidBatch에 묶은 geometry의 정점 수·물체 번호·삼각형 감김, (2) 일부 도형에만
// 물체 번호가 있으면 오류, (3) 실제 three 내장 셰이더 소스에 RigidBatch·InstanceLayer 주입이 들어가고 소비자 주입(extend)이 뒤따름,
// (4) 주입 대상이 없는 셰이더는 오류, (5) 인스턴스 레이어의 칸 넘침·빈 프레임을 확인합니다. 그리기·드로우콜은 미리보기 시나리오가 봅니다.
import assert from 'node:assert/strict';
import * as THREE from 'three';
import {
    InstanceLayer,
    MeshBatch,
    PartList,
    RigidBatch,
    createPoseCorrection,
    mergeColored,
    mergeShapes,
    warmUp,
} from '../../../dist/three-kit.js';

const SHADER = (name) => ({
    uniforms: {},
    vertexShader: THREE.ShaderLib[name].vertexShader,
    fragmentShader: THREE.ShaderLib[name].fragmentShader,
});

// (1) 물체 셋: 상자(물체 0), 좌우 거울 상자(물체 1), 구(물체 2)
const BATCH = new RigidBatch(THREE);
const BODIES = [BATCH.add(), BATCH.add(), BATCH.add()];
const PARTS = new PartList(THREE);
PARTS.body = BODIES[0];
PARTS.box(1, 1, 1, 0xff0000);
PARTS.body = BODIES[1];
PARTS.box(1, 1, 1, 0x00ff00, 2, 0, 0, { scale: [-1, 1, 1] });
PARTS.body = BODIES[2];
PARTS.sphere(0.5, 0x0000ff, -2, 0, 0);
const BOX_VERTICES = new THREE.BoxGeometry(1, 1, 1).getAttribute('position').count;
const SPHERE_VERTICES = new THREE.SphereGeometry(0.5, 12, 10).getAttribute('position').count;
const GEOMETRY = PARTS.build();
const POSITION = GEOMETRY.getAttribute('position');
const NORMAL = GEOMETRY.getAttribute('normal');
const SKIN = GEOMETRY.getAttribute('skinIndex');
assert.equal(POSITION.count, BOX_VERTICES * 2 + SPHERE_VERTICES);
for (let i = 0; i < POSITION.count; i++) {
    const EXPECTED = i < BOX_VERTICES ? 0 : i < BOX_VERTICES * 2 ? 1 : 2;
    assert.equal(SKIN.getX(i), EXPECTED);
    assert.equal(GEOMETRY.getAttribute('skinWeight').getX(i), 1);
}
// 거울 상자도 삼각형 감김(반시계)이 바깥 법선과 같은 쪽이어야 앞면이 보입니다.
const [A, B, C, EDGE1, EDGE2, FACE] = Array.from({ length: 6 }, () => new THREE.Vector3());
const INDEX = GEOMETRY.index;
for (let i = 0; i < BOX_VERTICES * 3; i += 3) {
    const IA = INDEX.getX(i);
    A.fromBufferAttribute(POSITION, IA);
    B.fromBufferAttribute(POSITION, INDEX.getX(i + 1));
    C.fromBufferAttribute(POSITION, INDEX.getX(i + 2));
    FACE.crossVectors(EDGE1.subVectors(B, A), EDGE2.subVectors(C, A));
    assert.ok(
        FACE.dot(new THREE.Vector3().fromBufferAttribute(NORMAL, IA)) > 0,
        `삼각형 ${i / 3}의 감김`,
    );
}
assert.ok(INDEX.count > BOX_VERTICES, '상자 둘 + 구의 삼각형');
const MATERIAL = BATCH.glowMaterial(new THREE.MeshStandardMaterial({ vertexColors: true }));
const MESH = BATCH.mesh(GEOMETRY, MATERIAL);
assert.ok(MESH.isSkinnedMesh && MESH.skeleton.bones.length === 3 && !MESH.frustumCulled);
assert.throws(() => BATCH.add(), /mesh\(\)를 만든 뒤/);

// (2) 일부 도형에만 물체 번호
const CUBE = new THREE.BoxGeometry(1, 1, 1);
assert.throws(
    () => mergeColored(THREE, [{ geometry: CUBE, body: 0 }, { geometry: CUBE }]),
    /body가 일부 도형에만/,
);

// (3) 실제 내장 셰이더에 주입
const STANDARD = SHADER('physical');
MATERIAL.onBeforeCompile(STANDARD);
assert.match(
    STANDARD.vertexShader,
    /uniform vec4 rigidGlow\[1\];[\s\S]*#include <skinbase_vertex>\n\tint rigidBody/,
);
assert.match(STANDARD.fragmentShader, /totalEmissiveRadiance = emissive \+ vec3\(vRigidGlow\)/);
BATCH.setGlow(BODIES[2], 0.5);
assert.equal(STANDARD.uniforms.rigidGlow.value[2], 0.5);

const MERGED = mergeShapes(THREE, {
    ring: new THREE.RingGeometry(0.3, 0.4, 16),
    dot: new THREE.CircleGeometry(0.1, 8),
});
assert.deepEqual(MERGED.shapes, { ring: 0, dot: 1 });
const INJECTED = [];
const LAYER = new InstanceLayer(THREE, {
    geometry: MERGED.geometry,
    capacity: 2,
    side: THREE.DoubleSide,
    extend: {
        key: 'mask',
        inject(shader) {
            INJECTED.push(shader.fragmentShader.includes('opacity * vInstanceOpacity'));
        },
    },
});
const BASIC = SHADER('basic');
LAYER.material.onBeforeCompile(BASIC);
assert.match(
    BASIC.vertexShader,
    /attribute float instanceShape;[\s\S]*abs\(aShape - instanceShape\) > 0\.5/,
);
assert.deepEqual(INJECTED, [true], '소비자 주입은 레이어 주입 뒤에 한 번');
assert.equal(LAYER.material.customProgramCacheKey(), 'three-kit-instance:shaped:blend:mask');

// (4) 주입 대상이 없으면 오류
assert.throws(
    () =>
        LAYER.material.onBeforeCompile({
            uniforms: {},
            vertexShader: 'void main() {}',
            fragmentShader: '',
        }),
    /주입 대상 "#include <begin_vertex>"이 없습니다/,
);
assert.throws(
    () => MATERIAL.onBeforeCompile({ ...SHADER('basic'), uniforms: {} }),
    /주입 대상 "vec3 totalEmissiveRadiance = emissive;"이 없습니다/,
);

// (5) 칸 넘침·빈 프레임
const M = new THREE.Matrix4();
const WHITE = new THREE.Color(1, 1, 1);
LAYER.begin();
LAYER.add(M, WHITE, 0.5, MERGED.shapes.dot);
LAYER.add(M, WHITE, 1, MERGED.shapes.ring);
LAYER.add(M, WHITE, 1, MERGED.shapes.ring);
LAYER.end();
assert.equal(LAYER.mesh.count, 2);
assert.ok(LAYER.mesh.visible);
assert.deepEqual([...LAYER.fades], [0.5, 1]);
assert.deepEqual([...LAYER.shapes], [1, 0]);
LAYER.begin();
LAYER.end();
assert.equal(LAYER.mesh.count, 0);
assert.equal(LAYER.mesh.visible, false);
LAYER.dispose();
BATCH.dispose();

// 조명 재질 인스턴스: 원본 텍스처·렌더 상태와 반투명도를 유지하고 색·발광만 인스턴스에서 읽습니다.
const MAP = new THREE.Texture();
const MATERIAL_TEMPLATE = new THREE.MeshStandardMaterial({
    map: MAP,
    color: 0x345678,
    emissive: 0xff0000,
    emissiveIntensity: 0.5,
    transparent: true,
    opacity: 0.75,
    depthWrite: false,
    side: THREE.DoubleSide,
    forceSinglePass: false,
});
MATERIAL_TEMPLATE.onBeforeCompile = (shader) => {
    shader.uniforms.custom = { value: 1 };
};
MATERIAL_TEMPLATE.customProgramCacheKey = () => 'template';
const LIT = new InstanceLayer(THREE, {
    geometry: CUBE,
    capacity: 2,
    material: MATERIAL_TEMPLATE,
    instanceEmissive: true,
});
const LIT_SHADER = SHADER('physical');
LIT.material.onBeforeCompile(LIT_SHADER);
assert.equal(LIT_SHADER.uniforms.custom.value, 1);
assert.match(
    LIT_SHADER.vertexShader,
    /attribute vec3 instanceEmissive;[\s\S]*vInstanceEmissive = instanceEmissive;/,
);
assert.match(
    LIT_SHADER.fragmentShader,
    /totalEmissiveRadiance = vInstanceEmissive;[\s\S]*#include <emissivemap_fragment>/,
);
assert.match(LIT.material.customProgramCacheKey(), /:template:true$/);
assert.notEqual(LIT.material, MATERIAL_TEMPLATE);
assert.equal(MATERIAL_TEMPLATE.color.getHex(), 0x345678);
assert.equal(LIT.material.color.getHex(), 0xffffff);
for (const KEY of ['map', 'transparent', 'opacity', 'depthWrite', 'side', 'forceSinglePass']) {
    assert.equal(LIT.material[KEY], MATERIAL_TEMPLATE[KEY], KEY);
}
LIT.begin();
LIT.add(M, WHITE, 1);
LIT.add(M, WHITE, 0.25, 0, new THREE.Color(0, 1.25, 0.25));
LIT.end();
assert.deepEqual([...LIT.emissive.array], [0.5, 0, 0, 0, 1.25, 0.25]);
assert.deepEqual(LIT.emissive.updateRanges, [{ start: 0, count: 6 }]);
LIT.begin();
LIT.add(M, WHITE, 1);
LIT.end();
assert.deepEqual(LIT.emissive.updateRanges, [{ start: 0, count: 3 }]);
LIT.dispose();
MATERIAL_TEMPLATE.dispose();
MAP.dispose();

// (6) warmUp: 그리는 동안만 숨김·절두체 컬링·scissor를 바꾸고, 오류가 나도 렌더러 상태와 그리기 수를 되돌립니다.
const HIDDEN_MESH = new THREE.Mesh();
HIDDEN_MESH.visible = false;
const WARM_SCENE = new THREE.Scene().add(HIDDEN_MESH);
const INFO = { render: { frame: 7, calls: 3, triangles: 30, points: 0, lines: 0 } };
const SEEN = [];
const FAKE = (fail) => ({
    info: INFO,
    shadowMap: { needsUpdate: true },
    getRenderTarget: () => 'target',
    getActiveCubeFace: () => 2,
    getActiveMipmapLevel: () => 1,
    getScissor: (box) => box.copy({ x: 5, y: 6, z: 7, w: 8 }),
    getScissorTest: () => false,
    setRenderTarget: (...args) => SEEN.push(['target', ...args]),
    setScissor: (...args) => SEEN.push(['scissor', ...args]),
    setScissorTest: (on) => SEEN.push(['test', on]),
    compile: () => SEEN.push(['compile', HIDDEN_MESH.visible, HIDDEN_MESH.frustumCulled]),
    render: () => {
        SEEN.push(['render']);
        INFO.render.calls += 4;
        INFO.render.frame++;
        if (fail) {
            throw new Error('render 실패');
        }
    },
    clear: () => SEEN.push(['clear']),
});
for (const FAIL of [false, true]) {
    SEEN.length = 0;
    const CALL = () => warmUp(FAKE(FAIL), WARM_SCENE, new THREE.PerspectiveCamera());
    if (FAIL) {
        assert.throws(CALL, /render 실패/);
    } else {
        CALL();
    }
    assert.deepEqual(SEEN.slice(0, 4), [
        ['target', null],
        ['scissor', 0, 0, 1, 1],
        ['test', true],
        ['compile', true, false],
    ]);
    assert.deepEqual(SEEN.slice(-3), [
        ['scissor', 5, 6, 7, 8],
        ['test', false],
        ['target', 'target', 2, 1],
    ]);
    assert.equal(
        SEEN.some(([name]) => name === 'clear'),
        !FAIL,
        '오류가 없으면 그린 1픽셀을 지웁니다',
    );
    assert.equal(HIDDEN_MESH.visible, false);
    assert.equal(HIDDEN_MESH.frustumCulled, true);
    assert.deepEqual(
        [INFO.render.calls, INFO.render.triangles],
        [3, 30],
        '준비용 그리기는 통계에 남지 않습니다',
    );
}
assert.equal(INFO.render.frame, 9, '프레임 번호는 되돌리지 않습니다');

// After rollback, preserve the last displayed pose and close the gap to a moving render target.
{
    const YAW = new THREE.Vector3(0, 1, 0);
    const SHOWN = new THREE.Object3D();
    const TARGET = new THREE.Object3D();
    const CORRECTION = createPoseCorrection(THREE);
    SHOWN.position.set(1, 2, 3);
    SHOWN.scale.set(2, 3, 4);
    SHOWN.quaternion.setFromAxisAngle(YAW, THREE.MathUtils.degToRad(359));
    TARGET.position.set(5, 6, 7);
    TARGET.quaternion.setFromAxisAngle(YAW, THREE.MathUtils.degToRad(1));
    const ANCHOR = SHOWN.clone(false);
    assert.equal(CORRECTION.correct(SHOWN, TARGET, 100), true);
    SHOWN.position.set(0, 0, 0);
    SHOWN.quaternion.identity();
    SHOWN.scale.setScalar(1);
    assert.equal(CORRECTION.apply(TARGET, 100), true);
    assert.ok(TARGET.position.equals(ANCHOR.position));
    assert.ok(TARGET.quaternion.equals(ANCHOR.quaternion));
    assert.ok(TARGET.scale.equals(ANCHOR.scale));

    TARGET.position.set(9, 7, 6);
    TARGET.scale.set(1, 2, 3);
    TARGET.quaternion.setFromAxisAngle(YAW, THREE.MathUtils.degToRad(21));
    assert.equal(CORRECTION.apply(TARGET, 150), true);
    assert.deepEqual(TARGET.position.toArray(), [7, 5, 4]);
    assert.deepEqual(TARGET.scale.toArray(), [1.5, 3, 4.5]);
    const SHORTEST = new THREE.Quaternion().setFromAxisAngle(YAW, THREE.MathUtils.degToRad(20));
    assert.ok(
        TARGET.quaternion.angleTo(SHORTEST) < 1e-7,
        '359° to 1° takes the shortest arc around the moving target',
    );

    const REANCHOR = TARGET.clone(false);
    TARGET.position.set(12, 15, 17);
    TARGET.scale.setScalar(2);
    TARGET.quaternion.setFromAxisAngle(YAW, THREE.MathUtils.degToRad(30));
    assert.equal(CORRECTION.correct(REANCHOR, TARGET, 150), true);
    assert.equal(CORRECTION.apply(TARGET, 150), true);
    assert.ok(TARGET.position.equals(REANCHOR.position));
    assert.ok(TARGET.quaternion.equals(REANCHOR.quaternion));
    assert.ok(TARGET.scale.equals(REANCHOR.scale));

    TARGET.position.set(14, 16, 18);
    TARGET.scale.setScalar(3);
    TARGET.quaternion.setFromAxisAngle(YAW, THREE.MathUtils.degToRad(50));
    const FINAL = TARGET.clone(false);
    assert.equal(CORRECTION.apply(TARGET, 250), false);
    assert.ok(TARGET.position.equals(FINAL.position));
    assert.ok(TARGET.quaternion.equals(FINAL.quaternion));
    assert.ok(TARGET.scale.equals(FINAL.scale));
}

// Translation may be owned by another renderer path. Local rotation still follows the moving basis.
{
    const X = new THREE.Vector3(1, 0, 0);
    const Y = new THREE.Vector3(0, 1, 0);
    const Z = new THREE.Vector3(0, 0, 1);
    const TARGET = new THREE.Object3D();
    const SHOWN = new THREE.Object3D();
    const CORRECTION = createPoseCorrection(THREE, { position: false });
    const LOCAL_DELTA = new THREE.Quaternion().setFromAxisAngle(Y, Math.PI / 3);
    TARGET.quaternion.setFromAxisAngle(X, Math.PI / 4);
    SHOWN.quaternion.copy(TARGET.quaternion).multiply(LOCAL_DELTA);
    SHOWN.position.set(10, 20, 30);
    assert.equal(CORRECTION.correct(SHOWN, TARGET, 0), true);
    TARGET.position.set(5, 6, 7);
    TARGET.quaternion.setFromAxisAngle(Z, Math.PI / 5);
    const MOVING = TARGET.quaternion.clone();
    const EXPECTED = MOVING.clone().multiply(
        new THREE.Quaternion().setFromAxisAngle(Y, Math.PI / 6),
    );
    assert.equal(CORRECTION.apply(TARGET, 50), true);
    assert.deepEqual(TARGET.position.toArray(), [5, 6, 7]);
    assert.ok(TARGET.quaternion.angleTo(EXPECTED) < 1e-7);
    CORRECTION.reset();
    TARGET.quaternion.copy(MOVING);
    assert.equal(CORRECTION.apply(TARGET, 51), false);
    assert.ok(TARGET.quaternion.equals(MOVING));

    assert.equal(CORRECTION.correct(TARGET, TARGET, 52), false);
    assert.equal(CORRECTION.correct(SHOWN, TARGET, 53), true);
    const EQUIVALENT = TARGET.clone(false);
    const { x: QX, y: QY, z: QZ, w: QW } = TARGET.quaternion;
    EQUIVALENT.quaternion.set(-QX, -QY, -QZ, -QW);
    assert.equal(CORRECTION.correct(EQUIVALENT, TARGET, 54), false);
    assert.equal(CORRECTION.apply(TARGET, 55), false);
    assert.ok(TARGET.quaternion.equals(MOVING));
}

{
    const SCENE = new THREE.Scene();
    const RIG = new THREE.Group();
    RIG.position.set(4, 0, 3);
    SCENE.add(RIG);
    const GEOMETRY = new THREE.BoxGeometry();
    const TEMPLATE = new THREE.MeshStandardMaterial({ color: 0x112233 });
    const FIRST = new THREE.Mesh(GEOMETRY, TEMPLATE.clone());
    const SECOND = new THREE.Mesh(GEOMETRY, TEMPLATE.clone());
    const TRANSPARENT = new THREE.Mesh(
        GEOMETRY,
        new THREE.MeshStandardMaterial({ transparent: true }),
    );
    const DIFFERENT = new THREE.Mesh(GEOMETRY, TEMPLATE.clone());
    SECOND.position.x = 2;
    SECOND.material.color.setHex(0xfef08a);
    DIFFERENT.material.roughness = 0.5;
    RIG.add(FIRST, SECOND, TRANSPARENT, DIFFERENT);
    const BATCH = new MeshBatch(THREE, SCENE);
    assert(BATCH.register(FIRST, { material: TEMPLATE }));
    assert(!BATCH.register(TRANSPARENT));
    assert(!BATCH.register(DIFFERENT, { material: TEMPLATE }));
    SCENE.updateMatrixWorld(true);
    BATCH.prepare();
    assert.equal(FIRST.layers.mask, 1);
    assert(BATCH.register(SECOND, { material: TEMPLATE }));
    BATCH.prepare();
    assert.deepEqual(BATCH.getStats(), {
        registered: 2,
        batches: 1,
        instances: 2,
        singletons: 0,
        uploads: 1,
        skipped: { material: 1, template: 1 },
    });
    const LAYER = SCENE.children.find((node) => node.isInstancedMesh);
    assert(LAYER);
    const POSE = new THREE.Matrix4();
    LAYER.getMatrixAt(1, POSE);
    assert(POSE.equals(SECOND.matrixWorld));
    const COLOR = new THREE.Color();
    LAYER.getColorAt(1, COLOR);
    assert(Math.abs(COLOR.b - SECOND.material.color.b) < 1e-6);
    BATCH.prepare();
    assert.equal(BATCH.getStats().uploads, 0);
    RIG.visible = false;
    BATCH.prepare();
    assert.equal(LAYER.count, 0);
    RIG.visible = true;
    SECOND.scale.x = -1;
    SCENE.updateMatrixWorld(true);
    BATCH.prepare();
    assert.equal(LAYER.count, 1);
    assert.equal(SECOND.layers.mask, 1);
    BATCH.unregister(FIRST);
    BATCH.prepare();
    assert.equal(LAYER.count, 0);
    BATCH.dispose();
    assert.equal(SECOND.layers.mask, 1);
    assert(!LAYER.parent);
}

console.log(`three-kit scenario PASS (three r${THREE.REVISION})`);
