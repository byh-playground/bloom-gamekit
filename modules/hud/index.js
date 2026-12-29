class Hud {
    static finite(value, name) {
        if (!Number.isFinite(value)) {
            throw new TypeError(`${name} must be finite`);
        }
        return value;
    }

    /** Shared sampled-pose anchor. Offsets are CSS pixels, independent of world zoom. */
    static resolveAnchorInto(camera, anchor, out) {
        const SPACE = anchor.space ?? 'world';
        if (SPACE === 'world') {
            camera.worldToScreenInto(anchor.x, anchor.y, anchor.z ?? 0, out);
        } else if (SPACE === 'screen') {
            out.x = Hud.finite(anchor.x, 'x');
            out.y = Hud.finite(anchor.y, 'y');
        } else {
            throw new RangeError('anchor.space must be world or screen');
        }
        out.x += Hud.finite(anchor.offsetX ?? 0, 'offsetX');
        out.y += Hud.finite(anchor.offsetY ?? 0, 'offsetY');
        const MARGIN = Hud.finite(anchor.margin ?? 0, 'margin');
        if (MARGIN < 0 || MARGIN * 2 > Math.min(camera.width, camera.height)) {
            throw new RangeError('margin outside viewport');
        }
        out.onScreen =
            out.x >= MARGIN && out.x <= camera.width - MARGIN && out.y >= MARGIN && out.y <= camera.height - MARGIN;
        out.visible = anchor.visible !== false && (anchor.clamp === true || out.onScreen);
        if (anchor.clamp === true) {
            out.x = Math.max(MARGIN, Math.min(camera.width - MARGIN, out.x));
            out.y = Math.max(MARGIN, Math.min(camera.height - MARGIN, out.y));
        }
        return out;
    }

    /** Choose the first fully visible, unoccupied label center in CSS pixels. */
    static resolveLabelInto(camera, { width, height, placements, obstacles = [], margin = 0 }, out) {
        if (Hud.finite(width, 'width') <= 0 || Hud.finite(height, 'height') <= 0 || Hud.finite(margin, 'margin') < 0) {
            throw new RangeError('label dimensions must be positive and margin nonnegative');
        }
        if (!Array.isArray(placements) || !Array.isArray(obstacles)) {
            throw new TypeError('placements and obstacles must be arrays');
        }
        for (const RECT of obstacles) {
            Hud.finite(RECT.x, 'obstacle.x');
            Hud.finite(RECT.y, 'obstacle.y');
            if (Hud.finite(RECT.width, 'obstacle.width') < 0 || Hud.finite(RECT.height, 'obstacle.height') < 0) {
                throw new RangeError('obstacle dimensions must be nonnegative');
            }
        }
        for (const { id: ID, anchor: ANCHOR } of placements) {
            if (typeof ID !== 'string' || !ID.length) {
                throw new TypeError('placement id must be a nonempty string');
            }
            Hud.resolveAnchorInto(camera, ANCHOR, out);
            if (!out.visible) {
                continue;
            }
            const LEFT = out.x - width / 2;
            const TOP = out.y - height / 2;
            if (
                LEFT < margin ||
                TOP < margin ||
                LEFT + width > camera.width - margin ||
                TOP + height > camera.height - margin
            ) {
                continue;
            }
            if (!Hud.obstructed(LEFT, TOP, LEFT + width, TOP + height, obstacles)) {
                out.placement = ID;
                return out;
            }
        }
        out.placement = null;
        out.visible = false;
        out.onScreen = false;
        out.x = 0;
        out.y = 0;
        return out;
    }

    static obstructed(left, top, right, bottom, obstacles) {
        for (const RECT of obstacles) {
            if (
                RECT.width &&
                RECT.height &&
                left < RECT.x + RECT.width &&
                right > RECT.x &&
                top < RECT.y + RECT.height &&
                bottom > RECT.y
            ) {
                return true;
            }
        }
        return false;
    }

    /** Canvas/WebGL callers reuse anchor output and choose their own text/shape adapter. */
    static paintAnchored(camera, anchor, out, paint) {
        if (typeof paint !== 'function') {
            throw new TypeError('paint required');
        }
        Hud.resolveAnchorInto(camera, anchor, out);
        if (out.visible) {
            paint(out);
        }
        return out.visible;
    }
}
const RESOLVE_ANCHOR_INTO = Hud.resolveAnchorInto;
const RESOLVE_LABEL_INTO = Hud.resolveLabelInto;
const PAINT_ANCHORED = Hud.paintAnchored;
export {
    RESOLVE_ANCHOR_INTO as resolveAnchorInto,
    RESOLVE_LABEL_INTO as resolveLabelInto,
    PAINT_ANCHORED as paintAnchored,
};

/** DOM binding updates existing nodes only. Supplied nodes/styles are restored on remove/dispose. */
export class DOMHud {
    constructor({ camera, root } = {}) {
        if (typeof camera?.worldToScreenInto !== 'function' || !root?.appendChild) {
            throw new TypeError('camera and DOM root required');
        }
        this.camera = camera;
        this.root = root;
        this.entries = new Map();
        this.disposed = false;
        this.stats = {
            writes: 0,
            nodes: 0,
        };
    }
    _ready() {
        if (this.disposed) {
            throw new Error('HUD disposed');
        }
    }
    add(id, { element, anchor, text } = {}) {
        this._ready();
        if (this.entries.has(id)) {
            throw new Error('duplicate HUD id');
        }
        if (!anchor || typeof anchor !== 'object') {
            throw new TypeError('anchor required');
        }
        if (text !== undefined && typeof text !== 'string' && typeof text !== 'number') {
            throw new TypeError('HUD text must be string or number');
        }
        const OWNED = !element;
        element ??= this.root.ownerDocument.createElement('span');
        if (!element.style || !element.setAttribute) {
            throw new TypeError('DOM element required');
        }
        const POINT = {};
        Hud.resolveAnchorInto(this.camera, anchor, POINT);
        const PREVIOUS = {
            css: element.getAttribute('style'),
            hidden: element.hidden,
            children: [...element.childNodes],
            parent: element.parentNode,
            next: element.nextSibling,
        };
        if (!OWNED && PREVIOUS.parent) {
            PREVIOUS.marker = element.ownerDocument.createComment('hud position');
            PREVIOUS.parent.insertBefore(PREVIOUS.marker, element);
        }
        element.style.position = 'absolute';
        element.style.left = '0';
        element.style.top = '0';
        element.style.pointerEvents = 'none';
        this.root.appendChild(element);
        this.entries.set(id, {
            element,
            anchor: {
                ...anchor,
            },
            point: POINT,
            owned: OWNED,
            previous: PREVIOUS,
            x: NaN,
            y: NaN,
            visible: null,
            text: undefined,
        });
        this.stats.nodes++;
        if (text !== undefined) {
            this.setText(id, text);
        }
        return element;
    }
    setText(id, text) {
        this._ready();
        const ENTRY = this.entries.get(id);
        if (!ENTRY) {
            throw new RangeError('unknown HUD id');
        }
        if (typeof text !== 'string' && typeof text !== 'number') {
            throw new TypeError('HUD text must be string or number');
        }
        text = String(text);
        if (ENTRY.text !== text) {
            ENTRY.element.textContent = text;
            ENTRY.text = text;
            this.stats.writes++;
        }
        return this;
    }
    setAnchor(id, anchor) {
        this._ready();
        const ENTRY = this.entries.get(id);
        if (!ENTRY) {
            throw new RangeError('unknown HUD id');
        }
        const NEXT = {
            ...ENTRY.anchor,
            ...anchor,
        };
        Hud.resolveAnchorInto(this.camera, NEXT, ENTRY.point);
        ENTRY.anchor = NEXT;
        return this;
    }
    update() {
        this._ready();
        for (const ENTRY of this.entries.values()) {
            const POINT = Hud.resolveAnchorInto(this.camera, ENTRY.anchor, ENTRY.point);
            if (POINT.visible !== ENTRY.visible) {
                ENTRY.element.hidden = !POINT.visible;
                ENTRY.visible = POINT.visible;
                this.stats.writes++;
            }
            if (POINT.visible && (POINT.x !== ENTRY.x || POINT.y !== ENTRY.y)) {
                ENTRY.element.style.transform = `translate(${POINT.x}px,${POINT.y}px) translate(-50%,-100%)`;
                ENTRY.x = POINT.x;
                ENTRY.y = POINT.y;
                this.stats.writes++;
            }
        }
        return this.stats;
    }
    remove(id) {
        const ENTRY = this.entries.get(id);
        if (!ENTRY) {
            return false;
        }
        const { element: ELEMENT, previous: PREVIOUS } = ENTRY;
        if (ENTRY.owned) {
            ELEMENT.remove();
        } else {
            if (PREVIOUS.css === null) {
                ELEMENT.removeAttribute('style');
            } else {
                ELEMENT.setAttribute('style', PREVIOUS.css);
            }
            ELEMENT.hidden = PREVIOUS.hidden;
            ELEMENT.replaceChildren(...PREVIOUS.children);
            if (PREVIOUS.parent) {
                PREVIOUS.parent.insertBefore(
                    ELEMENT,
                    PREVIOUS.marker?.parentNode === PREVIOUS.parent
                        ? PREVIOUS.marker
                        : PREVIOUS.next?.parentNode === PREVIOUS.parent
                          ? PREVIOUS.next
                          : null,
                );
            } else {
                ELEMENT.remove();
            }
            PREVIOUS.marker?.remove();
        }
        this.entries.delete(id);
        this.stats.nodes--;
        return true;
    }
    dispose() {
        if (this.disposed) {
            return;
        }
        for (const ID of this.entries.keys()) {
            this.remove(ID);
        }
        this.disposed = true;
    }
}

export {
    MultiplayerStatus,
    mountMultiplayerStatusBadge,
    fixedTickNeedAt,
    measureTickHeadroom,
} from './multiplayer-status.js';
export { ActionHints } from './action-hints.js';
