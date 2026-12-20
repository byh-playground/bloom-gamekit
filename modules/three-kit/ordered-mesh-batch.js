import { InstanceLayer } from './instance-layer.js';

function compare(a, b) {
    return a.groupOrder - b.groupOrder || a.renderOrder - b.renderOrder || b.z - a.z || a.id - b.id;
}

/** Batch uninterrupted runs of registered single-pass transparent meshes in Three's default order. */
export class OrderedMeshBatch {
    #entries = new Map();
    #groups = [];
    #scratch = [];
    #records = [];
    #proxyKeys = new WeakMap();

    constructor(three, renderer, scene) {
        this.three = three;
        this.renderer = renderer;
        this.scene = scene;
        this.projection = new three.Matrix4();
        this.inverse = new three.Matrix4();
        this.relative = new three.Matrix4();
        this.center = new three.Vector3();
        this.glow = new three.Color();
        renderer.setTransparentSort((a, b) =>
            compare(this.#proxyKeys.get(a.object) ?? a, this.#proxyKeys.get(b.object) ?? b),
        );
    }

    register(mesh, material = mesh.material) {
        if (this.#entries.has(mesh)) {
            return true;
        }
        const SOURCE = mesh.material;
        if (
            !mesh.isMesh ||
            mesh.isInstancedMesh ||
            mesh.isSkinnedMesh ||
            mesh.isBatchedMesh ||
            mesh.castShadow ||
            mesh.receiveShadow ||
            mesh.morphTargetInfluences?.length ||
            mesh.onBeforeRender !== this.three.Object3D.prototype.onBeforeRender ||
            mesh.onAfterRender !== this.three.Object3D.prototype.onAfterRender ||
            !SOURCE?.transparent ||
            !material.transparent ||
            SOURCE.type !== material.type ||
            (material.type !== 'MeshBasicMaterial' && material.type !== 'MeshStandardMaterial') ||
            SOURCE.side !== material.side ||
            SOURCE.depthWrite !== material.depthWrite ||
            SOURCE.depthTest !== material.depthTest ||
            SOURCE.blending !== this.three.NormalBlending ||
            material.blending !== this.three.NormalBlending ||
            SOURCE.stencilWrite ||
            material.stencilWrite ||
            (SOURCE.side === this.three.DoubleSide &&
                (!SOURCE.forceSinglePass || !material.forceSinglePass))
        ) {
            return false;
        }
        const MASK = mesh.layers.mask;
        let group = this.#groups.find(
            (item) =>
                item.geometry === mesh.geometry && item.material === material && item.mask === MASK,
        );
        if (!group) {
            group = {
                geometry: mesh.geometry,
                material,
                mask: MASK,
                layers: [],
                used: 0,
                count: 0,
            };
            this.#groups.push(group);
        }
        group.count++;
        this.#entries.set(mesh, group);
        return true;
    }

    unregister(mesh) {
        const GROUP = this.#entries.get(mesh);
        if (!GROUP) {
            return;
        }
        mesh.layers.mask = GROUP.mask;
        this.#entries.delete(mesh);
        GROUP.count--;
    }

    #collect(node, camera, groupOrder) {
        if (!node.visible) {
            return true;
        }
        if (node.layers.test(camera.layers)) {
            if (node.isGroup) {
                groupOrder = node.renderOrder;
            } else if (node.isLOD && node.autoUpdate) {
                return false;
            } else if (node.isMesh || node.isLine || node.isPoints || node.isSprite) {
                const MATERIAL = node.material;
                const TRANSPARENT = Array.isArray(MATERIAL)
                    ? MATERIAL.some((item) => item?.transparent && item.visible)
                    : MATERIAL?.transparent && MATERIAL.visible;
                if (TRANSPARENT) {
                    const CENTER = this.center;
                    if (node.isSprite) {
                        CENTER.setFromMatrixPosition(node.matrixWorld);
                    } else {
                        const BOUNDED = node.boundingSphere === undefined ? node.geometry : node;
                        if (!BOUNDED.boundingSphere) {
                            BOUNDED.computeBoundingSphere();
                        }
                        CENTER.copy(BOUNDED.boundingSphere.center).applyMatrix4(node.matrixWorld);
                    }
                    CENTER.applyMatrix4(this.projection);
                    const SLOT = this.#scratch.length;
                    const ITEM = (this.#records[SLOT] ??= {});
                    ITEM.object = node;
                    ITEM.group = this.#entries.get(node);
                    ITEM.id = node.id;
                    ITEM.groupOrder = groupOrder;
                    ITEM.renderOrder = node.renderOrder;
                    ITEM.z = CENTER.z;
                    this.#scratch.push(ITEM);
                }
            }
        }
        for (const CHILD of node.children) {
            if (!this.#collect(CHILD, camera, groupOrder)) {
                return false;
            }
        }
        return true;
    }

    #submit(items, start, end) {
        const FIRST = items[start];
        const GROUP = FIRST.group;
        const INDEX = GROUP.used++;
        let layer = GROUP.layers[INDEX];
        if (!layer || layer.capacity < end - start) {
            layer?.dispose();
            layer = new InstanceLayer(this.three, {
                geometry: GROUP.geometry,
                material: GROUP.material,
                capacity: Math.max(end - start, (layer?.capacity ?? 1) * 2),
                instanceEmissive: GROUP.material.isMeshStandardMaterial,
            });
            GROUP.layers[INDEX] = layer;
            layer.material.opacity = 1;
            layer.mesh.layers.mask = GROUP.mask;
            layer.mesh.name = `Ordered Effect / ${GROUP.material.name}`;
            this.scene.add(layer.mesh);
            layer.mesh.updateMatrixWorld();
        }
        const KEY = this.#proxyKeys.get(layer.mesh) ?? {};
        KEY.groupOrder = FIRST.groupOrder;
        KEY.renderOrder = FIRST.renderOrder;
        KEY.id = FIRST.id;
        KEY.z = FIRST.z;
        this.#proxyKeys.set(layer.mesh, KEY);
        layer.begin();
        for (let i = start; i < end; i++) {
            const OBJECT = items[i].object;
            const MATERIAL = OBJECT.material;
            if (MATERIAL.isMeshStandardMaterial) {
                this.glow.copy(MATERIAL.emissive).multiplyScalar(MATERIAL.emissiveIntensity);
            }
            this.relative.multiplyMatrices(this.inverse, OBJECT.matrixWorld);
            layer.add(this.relative, MATERIAL.color, MATERIAL.opacity, 0, this.glow);
            OBJECT.layers.disableAll();
        }
        layer.end();
    }

    prepare(camera) {
        for (const [MESH, GROUP] of this.#entries) {
            MESH.layers.mask = GROUP.mask;
        }
        for (const GROUP of this.#groups) {
            GROUP.used = 0;
            for (const LAYER of GROUP.layers) {
                LAYER.mesh.visible = false;
            }
        }
        if (
            !this.#groups.some((group) => group.count > 1) ||
            !this.renderer.sortObjects ||
            camera.isArrayCamera ||
            this.scene.overrideMaterial
        ) {
            return;
        }
        const ITEMS = this.#scratch;
        ITEMS.length = 0;
        this.projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
        if (!this.#collect(this.scene, camera, 0)) {
            for (const ITEM of ITEMS) {
                ITEM.object = ITEM.group = null;
            }
            return;
        }
        this.inverse.copy(this.scene.matrixWorld).invert();
        ITEMS.sort(compare);
        for (let i = 0; i < ITEMS.length;) {
            const FIRST = ITEMS[i];
            let end = i + 1;
            if (FIRST.group && FIRST.object.matrixWorld.determinant() > 0) {
                while (
                    end < ITEMS.length &&
                    ITEMS[end].group === FIRST.group &&
                    ITEMS[end].groupOrder === FIRST.groupOrder &&
                    ITEMS[end].renderOrder === FIRST.renderOrder &&
                    ITEMS[end].object.matrixWorld.determinant() > 0
                ) {
                    end++;
                }
                if (end - i > 1) {
                    this.#submit(ITEMS, i, end);
                }
            }
            i = end;
        }
        // Reusable render items should not keep removed game objects alive.
        for (const ITEM of ITEMS) {
            ITEM.object = ITEM.group = null;
        }
    }

    dispose() {
        for (const OBJECT of this.#entries.keys()) {
            this.unregister(OBJECT);
        }
        for (const GROUP of this.#groups) {
            for (const LAYER of GROUP.layers) {
                LAYER.dispose();
            }
        }
        this.#groups.length = 0;
        this.renderer.setTransparentSort(null);
    }
}
