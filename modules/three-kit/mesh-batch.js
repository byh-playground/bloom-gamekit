import { InstanceLayer } from './instance-layer.js';

// Color and emissive are the per-instance fields. Template textures must be the same handles.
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

function supported(three, material) {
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

function visibilityIn(node, parent) {
    let visible = true;
    for (let current = node; current; current = current.parent) {
        visible &&= current.visible;
        if (current === parent) return visible ? 1 : 0;
        if (current.isGroup && current.renderOrder !== 0) return -1;
    }
    return -1;
}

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
        if (this.#entries.has(mesh)) return true;
        const { three } = this;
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
            mesh.onBeforeRender !== three.Object3D.prototype.onBeforeRender ||
            mesh.onBeforeShadow !== three.Object3D.prototype.onBeforeShadow
        )
            return this.#skip('mesh');
        const source = mesh.material;
        if (!supported(three, source) || !supported(three, material)) return this.#skip('material');
        if (
            material !== source &&
            (!source.normalScale.equals(material.normalScale) ||
                !MATERIAL_FIELDS.every((key) => source[key] === material[key]))
        )
            return this.#skip('template');

        const { geometry, castShadow, receiveShadow, renderOrder } = mesh;
        const mask = mesh.layers.mask;
        let group;
        for (const candidate of this.#groups) {
            if (
                candidate.geometry === geometry &&
                candidate.material === material &&
                candidate.castShadow === castShadow &&
                candidate.receiveShadow === receiveShadow &&
                candidate.renderOrder === renderOrder &&
                candidate.mask === mask
            ) {
                group = candidate;
                break;
            }
        }
        if (!group) {
            group = {
                geometry,
                material,
                castShadow,
                receiveShadow,
                renderOrder,
                mask,
                entries: new Set(),
                visible: [],
                layer: null,
            };
            this.#groups.add(group);
        }
        const entry = {
            mesh,
            group,
            slot: -1,
            matrix: new three.Matrix4(),
            color: new three.Color(),
            glow: new three.Color(),
        };
        group.entries.add(entry);
        this.#entries.set(mesh, entry);
        return true;
    }

    unregister(mesh) {
        const entry = this.#entries.get(mesh);
        if (!entry) return false;
        const { group } = entry;
        mesh.layers.mask = group.mask;
        group.entries.delete(entry);
        this.#entries.delete(mesh);
        if (!group.entries.size) {
            group.layer?.dispose();
            this.#groups.delete(group);
        }
        return true;
    }

    #grow(group) {
        const capacity = Math.max(4, group.entries.size, (group.layer?.capacity ?? 0) * 2);
        group.layer?.dispose();
        group.layer = new InstanceLayer(this.three, {
            geometry: group.geometry,
            material: group.material,
            capacity,
            order: group.renderOrder,
            instanceEmissive: true,
        });
        group.layer.material.visible = true;
        const { mesh } = group.layer;
        mesh.name = `MeshBatch / ${group.material.name || 'standard'}`;
        mesh.castShadow = group.castShadow;
        mesh.receiveShadow = group.receiveShadow;
        mesh.layers.mask = group.mask;
        mesh.frustumCulled = true;
        this.parent.add(mesh);
        mesh.updateMatrixWorld();
    }

    prepare() {
        const stats = this.#stats;
        stats.batches = stats.instances = stats.singletons = stats.uploads = 0;
        this.inverse.copy(this.parent.matrixWorld).invert();
        for (const group of this.#groups) {
            if (group.entries.size === 1) {
                for (const { mesh } of group.entries) mesh.layers.mask = group.mask;
                if (group.layer) {
                    group.layer.begin();
                    group.layer.end();
                }
                stats.singletons++;
                continue;
            }
            let dirty = !group.layer || group.layer.capacity < group.entries.size;
            if (dirty) this.#grow(group);
            const { layer, visible } = group;
            visible.length = 0;
            for (const entry of group.entries) {
                const { mesh, matrix, color, glow } = entry;
                const visibility = visibilityIn(mesh, this.parent);
                mesh.layers.mask = visibility < 0 ? group.mask : 0;
                const material = mesh.material;
                if (!material.visible || visibility !== 1) {
                    entry.slot = -1;
                    continue;
                }
                this.relative.multiplyMatrices(this.inverse, mesh.matrixWorld);
                // Three.js cannot submit mirrored instances with one shared front-face state.
                if (this.relative.determinant() < 0) {
                    mesh.layers.mask = group.mask;
                    entry.slot = -1;
                    stats.singletons++;
                    continue;
                }
                this.emissive.copy(material.emissive).multiplyScalar(material.emissiveIntensity);
                dirty ||=
                    entry.slot !== visible.length ||
                    !matrix.equals(this.relative) ||
                    !color.equals(material.color) ||
                    !glow.equals(this.emissive);
                entry.slot = visible.length;
                matrix.copy(this.relative);
                color.copy(material.color);
                glow.copy(this.emissive);
                visible.push(entry);
            }
            if (dirty || layer.count !== visible.length) {
                layer.begin();
                for (const entry of visible) layer.add(entry.matrix, entry.color, 1, 0, entry.glow);
                layer.end();
                if (layer.mesh.visible) {
                    layer.mesh.computeBoundingSphere();
                    stats.uploads++;
                }
            }
            if (layer.count) {
                stats.batches++;
                stats.instances += layer.count;
            }
        }
    }

    getStats() {
        return { registered: this.#entries.size, ...this.#stats, skipped: Object.fromEntries(this.#skipped) };
    }

    dispose() {
        for (const mesh of this.#entries.keys()) this.unregister(mesh);
        this.#skipped.clear();
        this.prepare();
    }
}
