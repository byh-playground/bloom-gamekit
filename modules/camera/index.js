class Camera {
    static finite(n, name) {
        if (!Number.isFinite(n)) {
            throw new TypeError(`${name} must be finite`);
        }
        return n;
    }

    static positive(n, name) {
        Camera.finite(n, name);
        if (n <= 0) {
            throw new RangeError(`${name} must be positive`);
        }
        return n;
    }
}

export { CollisionBoom } from './collision-boom.js';

/** XYZ pitch projection. Absolute Z; terrain offsets belong to the caller. */
export class OrthographicProjection {
    constructor(options = {}) {
        this.configure({
            degrees: 40,
            pixel2to1: false,
            ...options,
        });
    }
    configure({ degrees = this._degrees, pixel2to1 = this.pixel2to1 } = {}) {
        Camera.finite(degrees, 'degrees');
        if (degrees <= 0 || degrees > 90) {
            throw new RangeError('degrees must be (0,90]');
        }
        if (typeof pixel2to1 !== 'boolean') {
            throw new TypeError('pixel2to1 must be boolean');
        }
        this._degrees = degrees;
        this.pixel2to1 = pixel2to1;
        this.K = pixel2to1 ? 0.5 : Math.sin((degrees * Math.PI) / 180);
        this.H = Math.sqrt(Math.max(0, 1 - this.K * this.K));
        this.degrees = (Math.asin(this.K) * 180) / Math.PI;
        return this;
    }
    projectInto(x, y, z, out) {
        Camera.finite(x, 'x');
        Camera.finite(y, 'y');
        Camera.finite(z, 'z');
        out.x = x;
        out.y = y * this.K - z * this.H;
        out.depth = y * this.H + z * this.K;
        return out;
    }
    groundInto(x, y, out, z = 0) {
        Camera.finite(x, 'x');
        Camera.finite(y, 'y');
        Camera.finite(z, 'z');
        out.x = x;
        out.y = (y + z * this.H) / this.K;
        out.z = z;
        return out;
    }
    depth(y, z = 0) {
        return Camera.finite(y, 'y') * this.H + Camera.finite(z, 'z') * this.K;
    }
    angle(angle) {
        Camera.finite(angle, 'angle');
        return Math.atan2(Math.sin(angle) * this.K, Math.cos(angle));
    }
    intentInto(x, y, out) {
        Camera.finite(x, 'x');
        Camera.finite(y, 'y');
        const MAGNITUDE = Math.min(1, Math.hypot(x, y)),
            WY = y / this.K,
            LENGTH = Math.hypot(x, WY);
        out.x = LENGTH ? (x / LENGTH) * MAGNITUDE : 0;
        out.y = LENGTH ? (WY / LENGTH) * MAGNITUDE : 0;
        return out;
    }
}
/** Projected-plane camera (center, zoom, rotation) over a CSS-pixel viewport; `applyToContext` hands it to rendering. */
export class CameraViewport {
    constructor({
        projection = new OrthographicProjection(),
        width = 1,
        height = 1,
        dpr = 1,
        left = 0,
        top = 0,
        x = 0,
        y = 0,
        zoom = 1,
        rotation = 0,
    } = {}) {
        if (typeof projection?.projectInto !== 'function' || typeof projection?.groundInto !== 'function') {
            throw new TypeError('projection contract required');
        }
        this.projection = projection;
        this.camera = {
            x: 0,
            y: 0,
            zoom: 1,
            rotation: 0,
        };
        this._point = {};
        this._matrix = new Array(6);
        this.shakeX = 0;
        this.shakeY = 0;
        this.setViewport({
            width,
            height,
            dpr,
            left,
            top,
        });
        this.setCamera({
            x,
            y,
            zoom,
            rotation,
        });
    }
    setViewport({ width = this.width, height = this.height, dpr = this.dpr, left = this.left, top = this.top } = {}) {
        Camera.positive(width, 'width');
        Camera.positive(height, 'height');
        Camera.positive(dpr, 'dpr');
        Camera.positive(width * dpr, 'backing width');
        Camera.positive(height * dpr, 'backing height');
        Camera.finite(left, 'left');
        Camera.finite(top, 'top');
        this.width = width;
        this.height = height;
        this.dpr = dpr;
        this.left = left;
        this.top = top;
        this.backingWidth = Math.max(1, Math.round(width * dpr));
        this.backingHeight = Math.max(1, Math.round(height * dpr));
        return this;
    }
    setCamera({ x = this.camera.x, y = this.camera.y, zoom = this.camera.zoom, rotation = this.camera.rotation } = {}) {
        Camera.finite(x, 'x');
        Camera.finite(y, 'y');
        Camera.positive(zoom, 'zoom');
        Camera.finite(rotation, 'rotation');
        Object.assign(this.camera, {
            x,
            y,
            zoom,
            rotation,
        });
        this._cos = Math.cos(rotation);
        this._sin = Math.sin(rotation);
        return this;
    }
    setShake(x = 0, y = 0) {
        this.shakeX = Camera.finite(x, 'x');
        this.shakeY = Camera.finite(y, 'y');
        return this;
    }
    /** Caller chooses target and duration. This modifies presentation only; no random source or authority. */
    follow(x, y, elapsedMs, halfLifeMs = 0) {
        Camera.finite(x, 'x');
        Camera.finite(y, 'y');
        Camera.finite(elapsedMs, 'elapsedMs');
        Camera.finite(halfLifeMs, 'halfLifeMs');
        if (elapsedMs < 0 || halfLifeMs < 0) {
            throw new RangeError('follow times must be nonnegative');
        }
        const A = halfLifeMs === 0 ? 1 : -Math.expm1((-Math.LN2 * elapsedMs) / halfLifeMs);
        return this.setCamera({
            x: this.camera.x + (x - this.camera.x) * A,
            y: this.camera.y + (y - this.camera.y) * A,
        });
    }
    /**
     * World plane to canvas backing pixels as six affine floats in Canvas `setTransform(a, b, c, d, e, f)` order,
     * with zoom, rotation, shake and the backing scale folded in.
     */
    transformInto(out) {
        const C = this.camera,
            SX = this.backingWidth / this.width,
            SY = this.backingHeight / this.height,
            A = SX * this._cos * C.zoom,
            CC = SX * this._sin * C.zoom,
            B = -SY * this._sin * C.zoom,
            D = SY * this._cos * C.zoom;
        out[0] = A;
        out[1] = B;
        out[2] = CC;
        out[3] = D;
        out[4] = SX * (this.width / 2 + this.shakeX) - A * C.x - CC * C.y;
        out[5] = SY * (this.height / 2 + this.shakeY) - B * C.x - D * C.y;
        return out;
    }
    /** Sets the context transform for this frame (`VectorContext` or Canvas2D). */
    applyToContext(context) {
        context.setTransform(...this.transformInto(this._matrix));
        return this;
    }
    /** Sizes the canvas backing store to the viewport times dpr; CSS size stays with the page. */
    resizeCanvas(canvas) {
        if (canvas.width !== this.backingWidth) {
            canvas.width = this.backingWidth;
        }
        if (canvas.height !== this.backingHeight) {
            canvas.height = this.backingHeight;
        }
        return this;
    }
    planeToScreenInto(x, y, out) {
        Camera.finite(x, 'x');
        Camera.finite(y, 'y');
        const DX = x - this.camera.x,
            DY = y - this.camera.y;
        out.x = (this._cos * DX + this._sin * DY) * this.camera.zoom + this.width / 2 + this.shakeX;
        out.y = (-this._sin * DX + this._cos * DY) * this.camera.zoom + this.height / 2 + this.shakeY;
        return out;
    }
    screenToPlaneInto(x, y, out) {
        Camera.finite(x, 'x');
        Camera.finite(y, 'y');
        const DX = (x - this.width / 2 - this.shakeX) / this.camera.zoom,
            DY = (y - this.height / 2 - this.shakeY) / this.camera.zoom;
        out.x = this._cos * DX - this._sin * DY + this.camera.x;
        out.y = this._sin * DX + this._cos * DY + this.camera.y;
        return out;
    }
    worldToScreenInto(x, y, z, out) {
        this.projection.projectInto(x, y, z, this._point);
        return this.planeToScreenInto(this._point.x, this._point.y, out);
    }
    clientToScreenInto(x, y, out) {
        out.x = Camera.finite(x, 'x') - this.left;
        out.y = Camera.finite(y, 'y') - this.top;
        return out;
    }
    screenToClientInto(x, y, out) {
        out.x = Camera.finite(x, 'x') + this.left;
        out.y = Camera.finite(y, 'y') + this.top;
        return out;
    }
    screenToBackingInto(x, y, out) {
        out.x = (Camera.finite(x, 'x') * this.backingWidth) / this.width;
        out.y = (Camera.finite(y, 'y') * this.backingHeight) / this.height;
        return out;
    }
    /** Exact flat inverse, or caller terrain intersection hook (returns boolean). No hidden iterative solver. */
    screenToGroundInto(x, y, out, { z = 0, intersect = null } = {}) {
        this.screenToPlaneInto(x, y, this._point);
        if (intersect !== null) {
            if (typeof intersect !== 'function') {
                throw new TypeError('intersect must be a function');
            }
            return intersect(this._point.x, this._point.y, this.projection, out);
        }
        this.projection.groundInto(this._point.x, this._point.y, out, z);
        return true;
    }
}
