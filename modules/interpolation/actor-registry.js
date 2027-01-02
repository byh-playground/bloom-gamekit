import { compileRenderSchema } from './render-schema.js';
import { PresentationFrame } from './presentation-session.js';

class ActorRegistryRules {
    static resetParts(parts) {
        for (const PART of parts) {
            PART.generation++;
            PART.source = {};
        }
    }
}

/** 표시 시계와 독립적인 액터 목록. 어댑터는 RenderObject의 스키마와 정적 capture/apply를 제공합니다. */
export class ActorRegistry {
    #adapter;
    #actors = new Map();
    #nodes = new Set();
    #nextId = 0;
    #entities = [];
    #applied = [];
    #drawing = false;

    /** @param {{adapter: typeof import('./render-object.js').RenderObject}} options 기본 포즈 어댑터 */
    constructor({ adapter }) {
        this.#adapter = adapter;
    }

    /** 루트와 부품은 같은 세대와 표시 정책을 사용합니다. predicted는 현재 값을 그대로 그립니다. */
    create(root, { mode = 'interpolated', adapter = this.#adapter } = {}) {
        if (mode !== 'interpolated' && mode !== 'predicted') {
            throw new TypeError('unknown actor mode');
        }
        const PARTS = [];
        const ADD = (node, type = this.#adapter) => {
            if (!node || this.#nodes.has(node)) {
                throw new Error('expected a unique actor node');
            }
            if (typeof type?.capture !== 'function' || typeof type.apply !== 'function') {
                throw new TypeError('pose adapter requires capture and apply');
            }
            compileRenderSchema(type);
            PARTS.push({ node, type, id: String(++this.#nextId), generation: 0, source: {}, restore: {} });
            this.#nodes.add(node);
        };
        ADD(root, adapter);
        const ACTOR = { mode, parts: PARTS };
        this.#actors.set(root, ACTOR);
        const LIVE = () => this.#actors.get(root) === ACTOR;
        return {
            root,
            add(node, type) {
                if (!LIVE()) {
                    throw new Error('actor already destroyed');
                }
                ADD(node, type);
            },
            reset: () => LIVE() && ActorRegistryRules.resetParts(PARTS),
            destroy: () => LIVE() && this.destroy(root),
        };
    }

    has(root) {
        return this.#actors.has(root);
    }

    destroy(root) {
        const ACTOR = this.#actors.get(root);
        if (!ACTOR) {
            return false;
        }
        for (const PART of ACTOR.parts) {
            this.#nodes.delete(PART.node);
        }
        return this.#actors.delete(root);
    }

    /**
     * 방 교체처럼 모든 액터의 세대를 끊을 때 호출합니다.
     * 같은 방의 보정은 생존 액터를 유지하고 새 revision의 reset 또는 rollback 패킷을 캡처합니다.
     */
    reset() {
        for (const ACTOR of this.#actors.values()) {
            ActorRegistryRules.resetParts(ACTOR.parts);
        }
    }

    forEach(visit) {
        for (const [ROOT, ACTOR] of this.#actors) {
            visit(ROOT, ACTOR.mode);
        }
    }

    /** 즉시 PresentationRuntime.capture에 넘길 재사용 목록. 시각·revision·sequence는 호출자가 정합니다. */
    capture() {
        if (this.#drawing) {
            throw new Error('cannot capture during presentation');
        }
        this.#entities.length = 0;
        for (const ACTOR of this.#actors.values()) {
            if (ACTOR.mode === 'predicted') {
                continue;
            }
            for (const PART of ACTOR.parts) {
                PART.type.capture(PART.source, PART.node, 'snapshot');
                this.#entities.push(PART);
            }
        }
        return this.#entities;
    }

    /** 루트의 추가 표시 채널(예: 발사체 진행률)을 같은 프레임에서 읽습니다. */
    modelFor(frame, root) {
        const ACTOR = this.#actors.get(root);
        return ACTOR && frame?.modelFor(ACTOR.parts[0].source);
    }

    /** 동기 draw 동안만 표시 포즈를 적용하고 예외가 나더라도 역순으로 복원합니다. */
    present(frame, draw) {
        return this.#present(frame, draw, false);
    }

    /** Hardened path: nodes spawned through create/add must have a declared
     * sample in the active PresentationSession frame. No raw fallback. */
    presentRequired(frame, draw) {
        if (!(frame instanceof PresentationFrame)) {
            throw new TypeError('A required PresentationSession frame is needed');
        }
        return this.#present(frame, draw, true);
    }

    #present(frame, draw, required) {
        if (this.#drawing) {
            throw new Error('nested actor presentation');
        }
        this.#drawing = true;
        try {
            if (frame) {
                for (const ACTOR of this.#actors.values()) {
                    if (ACTOR.mode === 'predicted') {
                        if (required) {
                            throw new Error('Predicted nodes must use a declared presentation sample');
                        }
                        continue;
                    }
                    for (const PART of ACTOR.parts) {
                        const POSE = required ? frame.require(PART.id, PART.generation) : frame.modelFor(PART.source);
                        if (POSE) {
                            PART.type.capture(PART.restore, PART.node, 'restore');
                            this.#applied.push(PART);
                            PART.type.apply(PART.node, POSE);
                        }
                    }
                }
            }
            return draw();
        } finally {
            this.#drawing = false;
            while (this.#applied.length) {
                const PART = this.#applied.pop();
                PART.type.apply(PART.node, PART.restore);
            }
        }
    }
}
