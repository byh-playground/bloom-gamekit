import { InstanceLayer } from './instance-layer.js';

// Color and emissive are the per-instance fields. Template textures must be the same handles.

class MeshBatchRules {
    static supported(three, material) {
        return (
            material?.type === 'MeshStandardMaterial' &&
            !material.transparent &&
            material.opacity === 1 &&
            !material.alphaTest &&
            !material.alphaHash &&
            !material.wireframe &&
            !material.stencilWrite &&
            !material.polygonOffset &&
            !material.clippingPlanes?.length &&
            material.blending === three.NormalBlending &&
            material.onBeforeCompile === three.Material.prototype.onBeforeCompile
        );
    }

    static visibilityIn(node, parent) {
        let visible = true;
        for (let current = node; current; current = current.parent) {
            visible &&= current.visible;
            if (current === parent) {
                return visible ? 1 : 0;
            }
            if (current.isGroup && current.renderOrder !== 0) {
                return -1;
            }
        }
        return -1;
    }
}

const MATERIAL_FIELDS = [
    'map',
    'normalMap',
    'normalMapType',
    'aoMap',
    'aoMapIntensity',
    'roughnessMap',
    'metalnessMap',
    'roughness',
    'metalness',
    'emissiveMap',
    'lightMap',
    'lightMapIntensity',
    'envMap',
    'envMapIntensity',
    'bumpMap',
    'bumpScale',
    'displacementMap',
    'displacementScale',
    'displacementBias',
    'alphaMap',
    'side',
    'shadowSide',
    'vertexColors',
    'flatShading',
    'fog',
    'toneMapped',
    'dithering',
    'depthFunc',
    'depthTest',
    'depthWrite',
    'colorWrite',
    'premultipliedAlpha',
    'alphaToCoverage',
];

/** Register opaque Three.js meshes and prepare their compatible instance groups after world matrices update. */
export class MeshBatch {
    #groups = new Set();
    #entries = new Map();
    #skipped = new Map();
    #stats = { batches: 0, instances: 0, singletons: 0, uploads: 0 };

    constructor(three, parent) {
        this.three = three;
        this.parent = parent;
        this.inverse = new three.Matrix4();
        this.relative = new three.Matrix4();
        this.emissive = new three.Color();
    }

    #skip(reason) {
        this.#skipped.set(reason, (this.#skipped.get(reason) ?? 0) + 1);
        return false;
    }

    register(mesh, { material = mesh?.material } = {}) {
        if (this.#entries.has(mesh)) {
            return true;
        }
        const { three: THREE } = this;
        if (
            !mesh?.isMesh ||
            mesh.isSkinnedMesh ||
            mesh.isInstancedMesh ||
            mesh.isBatchedMesh ||
            !mesh.geometry?.isBufferGeometry ||
            mesh.geometry.getAttribute('aShape') ||
            mesh.morphTargetInfluences?.length ||
            mesh.customDepthMaterial ||
            mesh.customDistanceMaterial ||
            mesh.onBeforeRender !== THREE.Object3D.prototype.onBeforeRender ||
            mesh.onBeforeShadow !== THREE.Object3D.prototype.onBeforeShadow
        ) {
            return this.#skip('mesh');
        }
        const SOURCE = mesh.material;
        if (!MeshBatchRules.supported(THREE, SOURCE) || !MeshBatchRules.supported(THREE, material)) {
            return this.#skip('material');
        }
        if (
            material !== SOURCE &&
            (!SOURCE.normalScale.equals(material.normalScale) ||
                !MATERIAL_FIELDS.every((key) => SOURCE[key] === material[key]))
        ) {
            return this.#skip('template');
        }

        const {
            geometry: GEOMETRY,
            castShadow: CAST_SHADOW,
            receiveShadow: RECEIVE_SHADOW,
            renderOrder: RENDER_ORDER,
        } = mesh;
        const MASK = mesh.layers.mask;
        let group;
        for (const CANDIDATE of this.#groups) {
            if (
                CANDIDATE.geometry === GEOMETRY &&
                CANDIDATE.material === material &&
                CANDIDATE.castShadow === CAST_SHADOW &&
                CANDIDATE.receiveShadow === RECEIVE_SHADOW &&
                CANDIDATE.renderOrder === RENDER_ORDER &&
                CANDIDATE.mask === MASK
            ) {
                group = CANDIDATE;
                break;
            }
        }
        if (!group) {
            group = {
                geometry: GEOMETRY,
                material,
                castShadow: CAST_SHADOW,
                receiveShadow: RECEIVE_SHADOW,
                renderOrder: RENDER_ORDER,
                mask: MASK,
                entries: new Set(),
                visible: [],
                layer: null,
            };
            this.#groups.add(group);
        }
        const ENTRY = {
            mesh,
            group,
            slot: -1,
            matrix: new THREE.Matrix4(),
            color: new THREE.Color(),
            glow: new THREE.Color(),
        };
        group.entries.add(ENTRY);
        this.#entries.set(mesh, ENTRY);
        return true;
    }

    unregister(mesh) {
        const ENTRY = this.#entries.get(mesh);
        if (!ENTRY) {
            return false;
        }
        const { group: GROUP } = ENTRY;
        mesh.layers.mask = GROUP.mask;
        GROUP.entries.delete(ENTRY);
        this.#entries.delete(mesh);
        if (!GROUP.entries.size) {
            GROUP.layer?.dispose();
            this.#groups.delete(GROUP);
        }
        return true;
    }

    #grow(group) {
        const CAPACITY = Math.max(4, group.entries.size, (group.layer?.capacity ?? 0) * 2);
        group.layer?.dispose();
        group.layer = new InstanceLayer(this.three, {
            geometry: group.geometry,
            material: group.material,
            capacity: CAPACITY,
            order: group.renderOrder,
            instanceEmissive: true,
        });
        group.layer.material.visible = true;
        const { mesh: MESH } = group.layer;
        MESH.name = `MeshBatch / ${group.material.name || 'standard'}`;
        MESH.castShadow = group.castShadow;
        MESH.receiveShadow = group.receiveShadow;
        MESH.layers.mask = group.mask;
        MESH.frustumCulled = true;
        this.parent.add(MESH);
        MESH.updateMatrixWorld();
    }

    prepare() {
        const STATS = this.#stats;
        STATS.batches = STATS.instances = STATS.singletons = STATS.uploads = 0;
        this.inverse.copy(this.parent.matrixWorld).invert();
        for (const GROUP of this.#groups) {
            if (GROUP.entries.size === 1) {
                for (const { mesh: MESH } of GROUP.entries) {
                    MESH.layers.mask = GROUP.mask;
                }
                if (GROUP.layer) {
                    GROUP.layer.begin();
                    GROUP.layer.end();
                }
                STATS.singletons++;
                continue;
            }
            let dirty = !GROUP.layer || GROUP.layer.capacity < GROUP.entries.size;
            if (dirty) {
                this.#grow(GROUP);
            }
            const { layer: LAYER, visible: VISIBLE } = GROUP;
            VISIBLE.length = 0;
            for (const ENTRY of GROUP.entries) {
                const { mesh: MESH, matrix: MATRIX, color: COLOR, glow: GLOW } = ENTRY;
                const VISIBILITY = MeshBatchRules.visibilityIn(MESH, this.parent);
                MESH.layers.mask = VISIBILITY < 0 ? GROUP.mask : 0;
                const MATERIAL = MESH.material;
                if (!MATERIAL.visible || VISIBILITY !== 1) {
                    ENTRY.slot = -1;
                    continue;
                }
                this.relative.multiplyMatrices(this.inverse, MESH.matrixWorld);
                // Three.js cannot submit mirrored instances with one shared front-face state.
                if (this.relative.determinant() < 0) {
                    MESH.layers.mask = GROUP.mask;
                    ENTRY.slot = -1;
                    STATS.singletons++;
                    continue;
                }
                this.emissive.copy(MATERIAL.emissive).multiplyScalar(MATERIAL.emissiveIntensity);
                dirty ||=
                    ENTRY.slot !== VISIBLE.length ||
                    !MATRIX.equals(this.relative) ||
                    !COLOR.equals(MATERIAL.color) ||
                    !GLOW.equals(this.emissive);
                ENTRY.slot = VISIBLE.length;
                MATRIX.copy(this.relative);
                COLOR.copy(MATERIAL.color);
                GLOW.copy(this.emissive);
                VISIBLE.push(ENTRY);
            }
            if (dirty || LAYER.count !== VISIBLE.length) {
                LAYER.begin();
                for (const ENTRY of VISIBLE) {
                    LAYER.add(ENTRY.matrix, ENTRY.color, 1, 0, ENTRY.glow);
                }
                LAYER.end();
                if (LAYER.mesh.visible) {
                    LAYER.mesh.computeBoundingSphere();
                    STATS.uploads++;
                }
            }
            if (LAYER.count) {
                STATS.batches++;
                STATS.instances += LAYER.count;
            }
        }
    }

    getStats() {
        return { registered: this.#entries.size, ...this.#stats, skipped: Object.fromEntries(this.#skipped) };
    }

    dispose() {
        for (const MESH of this.#entries.keys()) {
            this.unregister(MESH);
        }
        this.#skipped.clear();
        this.prepare();
    }
}
