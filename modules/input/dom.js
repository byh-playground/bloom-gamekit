import * as libm from '../deterministic/libm.generated.js';
import { ActionState } from './actions.js';

class PointerBindings {
    static bindings(value, name, pointer = false) {
        if (!value || typeof value !== 'object' || Array.isArray(value)) {
            throw new TypeError(`${name} must be an object`);
        }
        const MAP = new Map();
        for (const [KEY, ACTION] of Object.entries(value)) {
            if (!KEY.length || typeof ACTION !== 'string' || !ACTION.length) {
                throw new TypeError(`${name} requires nonempty action names`);
            }
            if (pointer && !/^[0-4]$/.test(KEY)) {
                throw new RangeError('pointerButtons keys must be 0..4');
            }
            MAP.set(pointer ? Number(KEY) : KEY, ACTION);
        }
        return MAP;
    }

    static positive(value, name) {
        if (!Number.isFinite(value) || value < 0) {
            throw new RangeError(`${name} must be a finite nonnegative number`);
        }
        return value;
    }

    static gestureOptions(value) {
        if (value === undefined || value === null) {
            return null;
        }
        if (typeof value !== 'object' || Array.isArray(value)) {
            throw new TypeError('gestures must be an object');
        }
        const RESULT = {
            tap: value.tap,
            doubleTap: value.doubleTap,
            hold: value.hold,
            holdMs: value.holdMs ?? 500,
            track: value.track ?? false,
            pointerType: value.pointerType,
            button: value.button ?? 0,
            tapMs: value.tapMs ?? (value.hold ? (value.holdMs ?? 500) : 400),
            doubleTapMs: value.doubleTapMs ?? 300,
            dragSlop: value.dragSlop ?? 12,
            doubleTapSlop: value.doubleTapSlop ?? 32,
        };
        for (const NAME of ['tap', 'doubleTap', 'hold']) {
            if (RESULT[NAME] !== undefined && (typeof RESULT[NAME] !== 'string' || !RESULT[NAME].length)) {
                throw new TypeError(`gestures.${NAME} must be a nonempty action name`);
            }
        }
        if (!RESULT.tap && !RESULT.doubleTap && !RESULT.hold) {
            throw new TypeError('gestures needs tap, doubleTap or hold');
        }
        if (RESULT.pointerType !== undefined && !['touch', 'mouse', 'pen'].includes(RESULT.pointerType)) {
            throw new TypeError('gestures.pointerType must be touch, mouse or pen');
        }
        if (typeof RESULT.track !== 'boolean' || (RESULT.track && !RESULT.hold)) {
            throw new TypeError('gestures.track requires hold');
        }
        if (!Number.isFinite(RESULT.holdMs) || RESULT.holdMs <= 0 || RESULT.holdMs > 2147483647) {
            throw new RangeError('gestures.holdMs must be a positive timer interval');
        }
        if (!Number.isInteger(RESULT.button) || RESULT.button < 0 || RESULT.button > 4) {
            throw new RangeError('gestures.button must be 0..4');
        }
        for (const NAME of ['tapMs', 'doubleTapMs', 'dragSlop', 'doubleTapSlop']) {
            PointerBindings.positive(RESULT[NAME], `gestures.${NAME}`);
        }
        return RESULT;
    }

    /**
     * client 좌표를 target의 CSS bounding rect 기준 x/y와 정규화 u/v로 변환합니다.
     * clamp·DPR 배율·월드/카메라 역투영은 하지 않습니다. 크기 0/비정상 좌표는 false이며 out을 보존합니다.
     * target은 회전/기울임 없는 border/padding 0 표면을 권장합니다.
     * @param {{clientX:number,clientY:number}} event
     * @param {{getBoundingClientRect:Function}} target
     * @param {{x:number,y:number,u:number,v:number}} out @returns {boolean}
     */
    static pointerPositionInto(event, target, out) {
        if (!out || typeof out !== 'object') {
            throw new TypeError('out must be a writable object');
        }
        const RECT = target.getBoundingClientRect();
        if (
            !Number.isFinite(event.clientX) ||
            !Number.isFinite(event.clientY) ||
            !Number.isFinite(RECT.left) ||
            !Number.isFinite(RECT.top) ||
            !Number.isFinite(RECT.width) ||
            !Number.isFinite(RECT.height) ||
            RECT.width <= 0 ||
            RECT.height <= 0
        ) {
            return false;
        }
        out.x = event.clientX - RECT.left;
        out.y = event.clientY - RECT.top;
        out.u = out.x / RECT.width;
        out.v = out.y / RECT.height;
        return true;
    }
}
const POINTER_POSITION_INTO = PointerBindings.pointerPositionInto;
export { POINTER_POSITION_INTO as pointerPositionInto };
const UI_TARGETS =
    'input, textarea, select, button, a[href], [contenteditable]:not([contenteditable="false"]), [data-gamekit-ui]';
const BUTTON_BITS = [1, 4, 2, 8, 16];

/**
 * 독립적인 DOM 수집 어댑터. hold를 선택한 경우에만 제스처 인식용 타이머를 사용합니다. 게임 명령과 tick은 호출자가 소유합니다.
 * keyboard는 event.code, mouse/touch/pen은 PointerEvents를 사용합니다.
 * @param {{target:HTMLElement,state?:ActionState,keys?:Record<string,string>,pointerButtons?:Record<number,string>,keyboardTarget?:EventTarget,excludeTarget?:string|false|((target:EventTarget,event:Event)=>boolean),preventDefault?:boolean,touchAction?:string,gestures?:{tap?:string,doubleTap?:string,hold?:string,holdMs?:number,track?:boolean,pointerType?:string,button?:number,tapMs?:number,doubleTapMs?:number,dragSlop?:number,doubleTapSlop?:number},onGesture?:(gesture:Object)=>void,onHoldChange?:(point:Object|null)=>void}} options
 * @returns {{state:ActionState,readonly disposed:boolean,samplePointerInto:Function,sampleLatestPointerInto:Function,cancelGestures:Function,releaseAll:Function,dispose:Function}}
 */
export function createDOMInput(...args) {
    return new DOMInput().open(...args);
}
class DOMInput {
    #target;
    #state;
    #excludeTarget;
    #preventDefault;
    #touchAction;
    #onGesture;
    #onHoldChange;
    #hold = null;
    #onPointer;
    #onRelease;
    #doc;
    #keyMap;
    #buttonMap;
    #gesture;
    #activeKeys;
    #pointers;
    #removers;
    #latest;
    #lastTap;
    #disposed;
    #oldTouchAction;
    open({
        target,
        state = new ActionState(),
        keys = {},
        pointerButtons = {},
        keyboardTarget = target?.ownerDocument,
        excludeTarget = UI_TARGETS,
        preventDefault = true,
        touchAction,
        gestures,
        onGesture,
        onHoldChange,
        onPointer,
        onRelease,
    } = {}) {
        const OWNER = this;
        this.#target = target;
        this.#state = state;
        this.#excludeTarget = excludeTarget;
        this.#preventDefault = preventDefault;
        this.#touchAction = touchAction;
        this.#onGesture = onGesture;
        this.#onHoldChange = onHoldChange;
        this.#onPointer = onPointer;
        this.#onRelease = onRelease;

        this.#doc = this.#target?.ownerDocument;
        if (
            !this.#target?.addEventListener ||
            !this.#target?.getBoundingClientRect ||
            !this.#doc?.addEventListener ||
            !keyboardTarget?.addEventListener
        ) {
            throw new TypeError('target needs a DOM ownerDocument; keyboardTarget must be an EventTarget');
        }
        if (!(this.#state instanceof ActionState)) {
            throw new TypeError('state must be an ActionState');
        }
        if (
            typeof this.#excludeTarget !== 'string' &&
            typeof this.#excludeTarget !== 'function' &&
            this.#excludeTarget !== false
        ) {
            throw new TypeError('excludeTarget must be a selector, predicate or false');
        }
        if (typeof this.#preventDefault !== 'boolean') {
            throw new TypeError('preventDefault must be boolean');
        }
        if (this.#touchAction !== undefined && typeof this.#touchAction !== 'string') {
            throw new TypeError('touchAction must be a string');
        }
        if (this.#onGesture !== undefined && typeof this.#onGesture !== 'function') {
            throw new TypeError('onGesture must be a function');
        }
        for (const [NAME, CALLBACK] of Object.entries({
            onPointer: this.#onPointer,
            onHoldChange: this.#onHoldChange,
            onRelease: this.#onRelease,
        })) {
            if (CALLBACK !== undefined && typeof CALLBACK !== 'function') {
                throw new TypeError(`${NAME} must be a function`);
            }
        }
        this.#keyMap = PointerBindings.bindings(keys, 'keys');
        this.#buttonMap = PointerBindings.bindings(pointerButtons, 'pointerButtons', true);
        this.#gesture = PointerBindings.gestureOptions(gestures);
        // 선택자 오류는 listener/style을 설치하기 전에 드러냅니다.
        if (typeof this.#excludeTarget === 'string' && this.#excludeTarget) {
            this.#target.matches?.(this.#excludeTarget);
        }
        this.#activeKeys = new Map();
        this.#pointers = new Map();
        this.#removers = [];
        this.#latest = null;
        this.#lastTap = null;
        this.#disposed = false;
        this.#oldTouchAction = this.#target.style?.touchAction;

        this.#listen(keyboardTarget, 'keydown', this.#keydown);
        // keydown 범위를 요소로 좁혀도 포커스가 UI로 옮겨진 뒤의 keyup은 놓치지 않습니다.
        this.#listen(this.#doc, 'keyup', this.#keyup, true);
        this.#listen(this.#target, 'pointerdown', this.#pointerdown, {
            passive: false,
        });
        this.#listen(this.#doc, 'pointerdown', this.#unrelatedDown, true);
        this.#listen(this.#doc, 'pointermove', this.#pointermove, {
            capture: true,
            passive: false,
        });
        this.#listen(this.#doc, 'pointerup', (event) => this.#pointerend(event, false), {
            capture: true,
            passive: false,
        });
        this.#listen(this.#doc, 'pointercancel', (event) => this.#pointerend(event, true), true);
        this.#listen(this.#target, 'lostpointercapture', this.#lostcapture);
        this.#listen(this.#doc, 'visibilitychange', (event) => {
            if (this.#doc.hidden) {
                this.#releaseAll(event);
            }
        });
        if (this.#doc.defaultView) {
            this.#listen(this.#doc.defaultView, 'blur', this.#releaseAll);
            this.#listen(this.#doc.defaultView, 'pagehide', this.#releaseAll);
        }
        if (this.#preventDefault && (this.#buttonMap.has(2) || this.#gesture?.button === 2)) {
            this.#listen(this.#target, 'contextmenu', (event) => {
                if (!this.#excluded(event)) {
                    this.#prevent(event);
                }
            });
        }
        if (this.#touchAction !== undefined && this.#target.style) {
            this.#target.style.touchAction = this.#touchAction;
        }
        return {
            state: this.#state,
            get disposed() {
                return OWNER.#disposed;
            },
            samplePointerInto: this.#samplePointerInto,
            sampleLatestPointerInto: this.#sampleLatestPointerInto,
            cancelGestures: this.#cancelGestures,
            releaseAll: this.#releaseAll,
            dispose: this.#dispose,
        };
    }
    #listen(owner, type, callback, options) {
        owner.addEventListener(type, callback, options);
        this.#removers.push(() => owner.removeEventListener(type, callback, options));
    }
    #prevent(event) {
        if (this.#preventDefault && event.cancelable) {
            event.preventDefault();
        }
    }
    #inside(event) {
        return (
            event.composedPath?.().includes(this.#target) ||
            event.target === this.#target ||
            this.#target.contains?.(event.target)
        );
    }
    #excluded(event) {
        if (this.#excludeTarget === false || this.#excludeTarget === '') {
            return false;
        }
        if (typeof this.#excludeTarget === 'function') {
            return !!(0, this.#excludeTarget)(event.target, event);
        }
        const PATH = event.composedPath?.() ?? [event.target];
        return PATH.some((node) => node?.closest?.(this.#excludeTarget));
    }
    #sample(record, out) {
        if (!record) {
            return false;
        }
        if (!out || typeof out !== 'object') {
            throw new TypeError('out must be a writable object');
        }
        out.pointerId = record.pointerId;
        out.pointerType = record.pointerType;
        out.x = record.x;
        out.y = record.y;
        out.u = record.u;
        out.v = record.v;
        out.buttons = record.buttons;
        out.timeMs = record.timeMs;
        out.active = record.active;
        return true;
    }
    #notifyPointer(type, record, originalEvent, reason) {
        if (!this.#onPointer) {
            return;
        }
        const VALUE = {
            type,
            originalEvent,
            reason,
        };
        this.#sample(record, VALUE);
        (0, this.#onPointer)(VALUE);
    }
    #updatePosition(record, event) {
        if (!PointerBindings.pointerPositionInto(event, this.#target, record)) {
            return false;
        }
        record.buttons = event.buttons;
        record.timeMs = event.timeStamp;
        this.#latest = record;
        return true;
    }
    #syncButtons(record, event) {
        for (const [BUTTON, ACTION] of this.#buttonMap) {
            const DOWN = (event.buttons & BUTTON_BITS[BUTTON]) !== 0;
            let source = record.sources.get(BUTTON);
            if (DOWN && !source) {
                source = Symbol(`pointer:${event.pointerId}:${BUTTON}`);
                record.sources.set(BUTTON, source);
                this.#state.set(ACTION, source, true);
            } else if (!DOWN && source) {
                this.#state.releaseSource(source);
                record.sources.delete(BUTTON);
            }
        }
    }
    #releaseCapture(id) {
        // pointerup 후 UA가 먼저 capture를 풀었거나 노드가 분리되어도 정리를 계속합니다.
        try {
            if (this.#target.hasPointerCapture?.(id)) {
                this.#target.releasePointerCapture(id);
            }
        } catch {
            /* 이미 해제된 capture */
        }
    }
    #dropPointer(record) {
        this.#pointers.delete(record.pointerId);
        record.active = false;
        for (const SOURCE of record.sources.values()) {
            this.#state.releaseSource(SOURCE);
        }
        record.sources.clear();
        this.#releaseCapture(record.pointerId);
        this.#stopHold(record);
    }
    #releaseAll = (event) => {
        const RELEASED = this.#onPointer ? [...this.#pointers.values()] : [];
        for (const SOURCE of this.#activeKeys.values()) {
            this.#state.releaseSource(SOURCE);
        }
        this.#activeKeys.clear();
        for (const RECORD of this.#pointers.values()) {
            this.#dropPointer(RECORD);
        }
        this.#lastTap = null;
        this.#latest = null;
        const REASON = typeof event === 'string' ? event : (event?.type ?? 'releaseAll');
        const ERRORS = [];
        for (const RECORD of RELEASED) {
            try {
                this.#notifyPointer('cancel', RECORD, event?.type ? event : null, REASON);
            } catch (error) {
                ERRORS.push(error);
            }
        }
        try {
            (0, this.#onRelease)?.({
                reason: REASON,
                originalEvent: event?.type ? event : null,
            });
        } catch (error) {
            ERRORS.push(error);
        }
        if (ERRORS.length) {
            throw new AggregateError(ERRORS, 'input release callbacks failed');
        }
    };
    #cancelGestures = () => {
        this.#lastTap = null;
        for (const RECORD of this.#pointers.values()) {
            this.#cancelGesture(RECORD);
        }
    };
    #stopHold(record) {
        if (this.#hold?.record !== record) {
            return;
        }
        clearTimeout(this.#hold.timer);
        this.#hold = null;
        this.#onHoldChange?.(null);
    }
    #previewHold(record) {
        if (!this.#onHoldChange) {
            return;
        }
        const POINT = {};
        this.#sample(record, POINT);
        this.#onHoldChange(POINT);
    }
    #startHold(record) {
        // Measure from receipt so a late down cannot race a queued cancel.
        const TIMER = setTimeout(() => {
            if (this.#hold?.record !== record) {
                return;
            }
            this.#cancelGesture(record);
            if (!this.#doc.hidden && !this.#disposed) {
                this.#emitGesture('hold', record, record.startMs + this.#gesture.holdMs);
            }
        }, this.#gesture.holdMs);
        this.#hold = { record, timer: TIMER };
        this.#previewHold(record);
    }
    #cancelGesture(record) {
        record.gestureCanceled = true;
        this.#stopHold(record);
        this.#lastTap = null;
    }
    #moved(record, event) {
        return libm.hypot(event.clientX - record.startX, event.clientY - record.startY) > this.#gesture.dragSlop;
    }
    #checkGesture(record, event) {
        if (!this.#gesture || record.gestureCanceled) {
            return;
        }
        if (
            (!this.#gesture.track && this.#moved(record, event)) ||
            (this.#gesture.hold && (record.u < 0 || record.u > 1 || record.v < 0 || record.v > 1)) ||
            (event.buttons & ~BUTTON_BITS[this.#gesture.button]) !== 0
        ) {
            this.#cancelGesture(record);
        }
    }
    #keydown = (event) => {
        const ACTION = this.#keyMap.get(event.code);
        if (!ACTION || this.#doc.hidden || this.#excluded(event)) {
            return;
        }
        // blur 후 재포커스 시 fresh down 없이 들어오는 OS repeat는 다시 hold하지 않습니다.
        if (!this.#activeKeys.has(event.code)) {
            if (event.repeat) {
                return;
            }
            const SOURCE = Symbol(`key:${event.code}`);
            this.#activeKeys.set(event.code, SOURCE);
            this.#state.set(ACTION, SOURCE, true);
        }
        this.#prevent(event);
    };
    #keyup = (event) => {
        const SOURCE = this.#activeKeys.get(event.code);
        if (!SOURCE) {
            return;
        }
        this.#state.releaseSource(SOURCE);
        this.#activeKeys.delete(event.code);
        // UI로 포커스가 옮겨져도 해제는 하되 UI의 기본 동작은 건드리지 않습니다.
        if (!this.#excluded(event)) {
            this.#prevent(event);
        }
    };
    #pointerdown = (event) => {
        if (this.#doc.hidden || this.#excluded(event) || this.#pointers.has(event.pointerId)) {
            return;
        }
        if (!this.#buttonMap.has(event.button) && (!this.#gesture || event.button !== this.#gesture.button)) {
            return;
        }
        const RECORD = {
            pointerId: event.pointerId,
            pointerType: event.pointerType,
            active: true,
            sources: new Map(),
            startX: event.clientX,
            startY: event.clientY,
            startMs: event.timeStamp,
            gestureCanceled:
                !this.#gesture ||
                event.button !== this.#gesture.button ||
                (this.#gesture.pointerType !== undefined && event.pointerType !== this.#gesture.pointerType) ||
                (this.#gesture.track ? !!this.#hold : this.#pointers.size > 0),
        };
        if (!this.#updatePosition(RECORD, event)) {
            return;
        }
        if (this.#pointers.size && !this.#gesture?.track) {
            for (const OTHER of this.#pointers.values()) {
                this.#cancelGesture(OTHER);
            }
        }
        this.#pointers.set(event.pointerId, RECORD);
        this.#syncButtons(RECORD, event);
        this.#checkGesture(RECORD, event);
        try {
            this.#target.setPointerCapture?.(event.pointerId);
        } catch {
            /* document listener가 capture 실패를 보완합니다. */
        }
        this.#prevent(event);
        if (this.#gesture?.hold && !RECORD.gestureCanceled) {
            this.#startHold(RECORD);
        }
        this.#notifyPointer('down', RECORD, event);
    };
    #pointermove = (event) => {
        const RECORD = this.#pointers.get(event.pointerId);
        if (!RECORD) {
            if (this.#inside(event) && !this.#excluded(event)) {
                const HOVER =
                    this.#latest && !this.#latest.active && this.#latest.pointerId === event.pointerId
                        ? this.#latest
                        : {
                              pointerId: event.pointerId,
                              pointerType: event.pointerType,
                              active: false,
                          };
                if (this.#updatePosition(HOVER, event)) {
                    this.#notifyPointer('move', HOVER, event);
                }
            }
            return;
        }
        if (!this.#updatePosition(RECORD, event)) {
            this.#cancelGesture(RECORD);
        }
        this.#checkGesture(RECORD, event);
        this.#syncButtons(RECORD, event);
        this.#prevent(event);
        if (this.#hold?.record === RECORD) {
            this.#previewHold(RECORD);
        }
        this.#notifyPointer('move', RECORD, event);
    };
    #pointerend(event, canceled) {
        const RECORD = this.#pointers.get(event.pointerId);
        if (!RECORD) {
            return;
        }
        const VALID_POSITION = this.#updatePosition(RECORD, event);
        this.#checkGesture(RECORD, event);
        // 삭제를 먼저 해서 정상 up 이후의 lostpointercapture가 다음 tap 후보를 지우지 않게 합니다.
        this.#dropPointer(RECORD);
        if (!canceled) {
            this.#prevent(event);
        }
        this.#notifyPointer(canceled ? 'cancel' : 'up', RECORD, event, canceled ? 'pointercancel' : undefined);
        if (!this.#gesture) {
            return;
        }
        const DURATION = event.timeStamp - RECORD.startMs;
        if (
            canceled ||
            !VALID_POSITION ||
            RECORD.gestureCanceled ||
            !Number.isFinite(DURATION) ||
            DURATION < 0 ||
            RECORD.u < 0 ||
            RECORD.u > 1 ||
            RECORD.v < 0 ||
            RECORD.v > 1
        ) {
            this.#lastTap = null;
            return;
        }
        if (this.#gesture.hold && DURATION >= this.#gesture.holdMs) {
            this.#lastTap = null;
            this.#emitGesture('hold', RECORD, RECORD.timeMs);
            return;
        }
        if (DURATION > this.#gesture.tapMs || (!this.#gesture.tap && !this.#gesture.doubleTap)) {
            this.#lastTap = null;
            return;
        }
        const GAP = this.#lastTap ? event.timeStamp - this.#lastTap.timeMs : Infinity;
        const DOUBLE =
            !!this.#gesture.doubleTap &&
            !!this.#lastTap &&
            this.#lastTap.pointerType === RECORD.pointerType &&
            GAP >= 0 &&
            GAP <= this.#gesture.doubleTapMs &&
            libm.hypot(event.clientX - this.#lastTap.clientX, event.clientY - this.#lastTap.clientY) <=
                this.#gesture.doubleTapSlop;
        const TYPE = DOUBLE ? 'doubleTap' : 'tap';
        this.#lastTap = DOUBLE
            ? null
            : {
                  timeMs: event.timeStamp,
                  clientX: event.clientX,
                  clientY: event.clientY,
                  pointerType: RECORD.pointerType,
              };
        this.#emitGesture(TYPE, RECORD, RECORD.timeMs);
    }
    #emitGesture(type, record, timeMs) {
        const ACTION = this.#gesture[type];
        if (ACTION) {
            this.#state.pulse(ACTION);
        }
        (0, this.#onGesture)?.({
            type,
            action: ACTION ?? null,
            pointerId: record.pointerId,
            pointerType: record.pointerType,
            x: record.x,
            y: record.y,
            u: record.u,
            v: record.v,
            timeMs,
        });
    }
    #unrelatedDown = (event) => {
        if (this.#gesture?.track) {
            if (!this.#inside(event) || this.#pointers.size) {
                this.#lastTap = null;
            }
            return;
        }
        if (
            !this.#inside(event) ||
            this.#excluded(event) ||
            (!this.#buttonMap.has(event.button) && this.#gesture && event.button !== this.#gesture.button)
        ) {
            this.#lastTap = null;
            for (const RECORD of this.#pointers.values()) {
                this.#cancelGesture(RECORD);
            }
        }
    };
    #lostcapture = (event) => {
        const RECORD = this.#pointers.get(event.pointerId);
        if (!RECORD) {
            return;
        }
        this.#dropPointer(RECORD);
        this.#lastTap = null;
        this.#notifyPointer('cancel', RECORD, event, 'lostpointercapture');
    };
    #samplePointerInto = (pointerId, out) => {
        return this.#sample(this.#pointers.get(pointerId), out);
    };
    #sampleLatestPointerInto = (out) => {
        return this.#sample(this.#latest, out);
    };
    #dispose = () => {
        if (this.#disposed) {
            return;
        }
        this.#disposed = true;
        for (const REMOVE of this.#removers) {
            REMOVE();
        }
        try {
            this.#releaseAll('dispose');
        } finally {
            if (this.#touchAction !== undefined && this.#target.style?.touchAction === this.#touchAction) {
                this.#target.style.touchAction = this.#oldTouchAction;
            }
        }
    };
}
