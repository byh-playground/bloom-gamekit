class WheelRules {
    // 화면 안에서 쓸 수 있는 가장 긴 원호를 찾습니다. 시작 방향은 위쪽입니다.
    static arcAt(x, y, radius, width, height) {
        const STEPS = 120;
        const STEP = (2 * Math.PI) / STEPS;
        let start = 0;
        let length = 0;
        let run = 0;
        for (let i = 0; i < STEPS * 2; i++) {
            const ANGLE = i * STEP;
            const LEFT = x + Math.sin(ANGLE) * radius;
            const TOP = y - Math.cos(ANGLE) * radius;
            if (LEFT < 34 || LEFT > width - 34 || TOP < 34 || TOP > height - 34) {
                run = 0;
                continue;
            }
            run++;
            if (run > length) {
                length = run;
                start = i - run + 1;
                if (length === STEPS) {
                    break;
                }
            }
        }
        return { start: start * STEP, span: Math.max(0, length - 1) * STEP, full: length === STEPS };
    }

    static layout(x, y, buttons) {
        const WIDTH = window.innerWidth;
        const HEIGHT = window.innerHeight;
        let best;
        for (let radius = MIN_RADIUS; radius <= Math.max(MIN_RADIUS, WIDTH, HEIGHT); radius += 4) {
            const ARC = WheelRules.arcAt(x, y, radius, WIDTH, HEIGHT);
            const STEP = ARC.full ? (2 * Math.PI) / buttons.length : ARC.span / Math.max(1, buttons.length - 1);
            const SPACE = 2 * radius * Math.sin(Math.min(Math.PI, STEP) / 2);
            if (!best || SPACE > best.space) {
                best = { radius, space: SPACE, step: STEP, start: ARC.start };
            }
            if (SPACE >= 64 || buttons.length === 1) {
                break;
            }
        }
        const { radius: RADIUS, step: STEP, start: START } = best;
        return buttons.map((button, index) => {
            const ANGLE = START + STEP * index;
            const DX = Math.sin(ANGLE);
            const DY = -Math.cos(ANGLE);
            button.style.left = x + DX * RADIUS + 'px';
            button.style.top = y + DY * RADIUS + 'px';
            button.style.setProperty('--gk-ray-angle', ANGLE + Math.PI / 2 + 'rad');
            button.style.setProperty('--gk-ray-length', RADIUS + 'px');
            return { dx: DX, dy: DY, minDot: Math.cos(Math.min(Math.PI / 2, Math.max(STEP / 2, 0.25))) - 1e-9 };
        });
    }
}

const MIN_RADIUS = 64;
const SELECT_DISTANCE = 16;

/** 한 포인터가 누른 지점에서 방향을 고릅니다. 취소 경로에서는 전송하지 않습니다. */
export function installWheel(toggle, panel, buttons, choose, ...args) {
    return new Wheel().open(toggle, panel, buttons, choose, ...args);
}
class Wheel {
    #toggle;
    #panel;
    #buttons;
    #hub;
    #events;
    #gesture;
    #selected;
    open(toggle, panel, buttons, choose) {
        this.#toggle = toggle;
        this.#panel = panel;
        this.#buttons = buttons;

        this.#hub = document.createElement('span');
        this.#hub.className = 'gk-emote-hub';
        this.#panel.append(this.#hub);
        this.#panel.popover = 'manual';
        this.#events = new AbortController();
        const OPTIONS = { signal: this.#events.signal };
        this.#gesture = null;
        this.#selected = -1;

        this.#panel.addEventListener(
            'click',
            (event) => {
                if (this.#gesture) {
                    event.stopPropagation();
                }
            },
            { ...OPTIONS, capture: true },
        );
        this.#toggle.addEventListener(
            'pointerdown',
            (event) => {
                if (this.#gesture || this.#toggle.disabled || event.button !== 0) {
                    return;
                }
                this.#toggle.setPointerCapture(event.pointerId);
                this.#gesture = {
                    id: event.pointerId,
                    x: event.clientX,
                    y: event.clientY,
                    directions: this.#open(event.clientX, event.clientY),
                };
            },
            OPTIONS,
        );
        // 드래그 뒤 브라우저의 스크롤 관성이 다음 HUD 탭을 삼키지 않도록 합니다.
        this.#toggle.addEventListener(
            'touchmove',
            (event) => {
                if (this.#gesture && event.cancelable) {
                    event.preventDefault();
                }
            },
            { ...OPTIONS, passive: false },
        );
        this.#toggle.addEventListener('pointermove', this.#move, OPTIONS);
        this.#toggle.addEventListener(
            'pointerup',
            (event) => {
                if (this.#gesture?.id !== event.pointerId) {
                    return;
                }
                this.#move(event);
                const INDEX = this.#selected;
                this.#close();
                if (INDEX !== -1) {
                    choose(INDEX);
                }
            },
            OPTIONS,
        );

        this.#toggle.addEventListener('pointercancel', this.#cancel, OPTIONS);
        this.#toggle.addEventListener('lostpointercapture', this.#cancel, OPTIONS);
        this.#toggle.addEventListener('contextmenu', (event) => event.preventDefault(), OPTIONS);
        // 키보드 및 보조기기 활성화만 별도 선택 모드로 엽니다.
        this.#toggle.addEventListener(
            'click',
            (event) => {
                if (event.detail !== 0 || this.#gesture) {
                    return;
                }
                if (!this.#panel.hidden) {
                    this.#close();
                    return;
                }
                const BOX = this.#toggle.getBoundingClientRect();
                this.#open(BOX.left + BOX.width / 2, BOX.top + BOX.height / 2);
                this.#buttons[0].focus({ preventScroll: true });
            },
            OPTIONS,
        );
        window.addEventListener(
            'keydown',
            (event) => {
                if (event.key === 'Escape' && !this.#panel.hidden) {
                    event.stopPropagation();
                    this.#close();
                    this.#toggle.focus({ preventScroll: true });
                }
            },
            { ...OPTIONS, capture: true },
        );

        document.addEventListener('pointerdown', this.#outside, { ...OPTIONS, capture: true });
        document.addEventListener('focusin', this.#outside, OPTIONS);
        window.addEventListener('blur', this.#close, OPTIONS);
        window.addEventListener('resize', this.#close, OPTIONS);
        document.addEventListener('visibilitychange', this.#close, OPTIONS);
        return {
            close: this.#close,
            destroy: this.#destroy,
        };
    }
    #highlight(index) {
        if (this.#selected !== -1) {
            delete this.#buttons[this.#selected].dataset.selected;
        }
        this.#selected = index;
        if (index !== -1) {
            this.#buttons[index].dataset.selected = 'true';
        }
        this.#hub.textContent = index === -1 ? '취소' : this.#buttons[index].title;
    }
    #close = () => {
        const ID = this.#gesture?.id;
        this.#gesture = null;
        if (ID != null && this.#toggle.hasPointerCapture(ID)) {
            this.#toggle.releasePointerCapture(ID);
        }
        if (!this.#panel.hidden) {
            this.#panel.hidePopover();
            this.#panel.hidden = true;
            this.#toggle.setAttribute('aria-expanded', 'false');
            this.#highlight(-1);
        }
    };
    #open(x, y) {
        const DIRECTIONS = WheelRules.layout(x, y, this.#buttons);
        this.#hub.style.left = x + 'px';
        this.#hub.style.top = y + 'px';
        this.#highlight(-1);
        this.#panel.hidden = false;
        this.#panel.showPopover();
        this.#toggle.setAttribute('aria-expanded', 'true');
        return DIRECTIONS;
    }
    #move = (event) => {
        if (this.#gesture?.id !== event.pointerId) {
            return;
        }
        event.stopPropagation();
        const X = event.clientX - this.#gesture.x;
        const Y = event.clientY - this.#gesture.y;
        const LENGTH = Math.hypot(X, Y);
        let next = -1;
        let best = 0;
        if (LENGTH >= SELECT_DISTANCE) {
            for (const [INDEX, DIR] of this.#gesture.directions.entries()) {
                const DOT = (X * DIR.dx + Y * DIR.dy) / LENGTH;
                if (DOT >= DIR.minDot && DOT > best) {
                    next = INDEX;
                    best = DOT;
                }
            }
        }
        if (next !== this.#selected) {
            this.#highlight(next);
        }
    };
    #cancel = (event) => {
        if (this.#gesture?.id === event.pointerId) {
            this.#close();
        }
    };
    #outside = (event) => {
        if (
            !this.#gesture &&
            !this.#panel.hidden &&
            !this.#panel.contains(event.target) &&
            event.target !== this.#toggle
        ) {
            this.#close();
        }
    };
    #destroy = () => {
        this.#close();
        this.#events.abort();
    };
}
