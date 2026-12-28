import { dragInto } from './gestures.js';

/**
 * 정사각형 패드의 첫 포인터를 길이 1 이하의 축으로 변환한다. +y는 아래쪽이다.
 * radius와 deadzone은 패드 지름 기준 비율이며, 포인터 캡처와 해제는 createDOMInput이 맡는다.
 */
export class VirtualStick {
    #radius;
    #deadzone;
    #owner = null;
    #drag = {};
    #x = 0;
    #y = 0;

    constructor({ radius = 0.5, deadzone = 0 } = {}) {
        if (!Number.isFinite(radius) || radius <= 0 || radius > 0.5) {
            throw new RangeError('radius must be in (0, 0.5]');
        }
        if (!Number.isFinite(deadzone) || deadzone < 0 || deadzone >= radius) {
            throw new RangeError('deadzone must be in [0, radius)');
        }
        this.#radius = radius;
        this.#deadzone = deadzone;
    }

    get active() {
        return this.#owner !== null;
    }

    get x() {
        return this.#x;
    }

    get y() {
        return this.#y;
    }

    /** createDOMInput의 onPointer 표본을 받아 이 스틱이 처리한 경우에만 true를 반환한다. */
    handle({ type, pointerId, u, v, active }) {
        if (!this.active) {
            if (type !== 'down' || !active || !Number.isSafeInteger(pointerId)) {
                return false;
            }
            this.#owner = pointerId;
        }
        if (this.#owner !== pointerId) {
            return false;
        }
        if (type === 'up' || type === 'cancel' || !active || !Number.isFinite(u) || !Number.isFinite(v)) {
            this.reset();
            return true;
        }

        const DRAG = dragInto(0.5, 0.5, u, v, this.#radius, this.#drag);
        if (DRAG.distance <= this.#deadzone) {
            this.#x = this.#y = 0;
        } else {
            const STRENGTH = DRAG.scale < 1 ? 1 : (DRAG.distance - this.#deadzone) / (this.#radius - this.#deadzone);
            this.#x = (DRAG.dx / DRAG.distance) * STRENGTH;
            this.#y = (DRAG.dy / DRAG.distance) * STRENGTH;
        }
        return true;
    }

    reset() {
        this.#owner = null;
        this.#x = this.#y = 0;
    }
}
