// 화면 안에서 쓸 수 있는 가장 긴 원호를 찾습니다. 시작 방향은 위쪽입니다.
function arcAt(x, y, radius, width, height) {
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

const MIN_RADIUS = 64;
const SELECT_DISTANCE = 16;

function layout(x, y, buttons) {
    const WIDTH = window.innerWidth;
    const HEIGHT = window.innerHeight;
    let best;
    for (let radius = MIN_RADIUS; radius <= Math.max(MIN_RADIUS, WIDTH, HEIGHT); radius += 4) {
        const ARC = arcAt(x, y, radius, WIDTH, HEIGHT);
        const STEP = ARC.full
            ? (2 * Math.PI) / buttons.length
            : ARC.span / Math.max(1, buttons.length - 1);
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
        return {
            dx: DX,
            dy: DY,
            minDot: Math.cos(Math.min(Math.PI / 2, Math.max(STEP / 2, 0.25))) - 1e-9,
        };
    });
}

/** 한 포인터가 누른 지점에서 방향을 고릅니다. 취소 경로에서는 전송하지 않습니다. */
export function installWheel(toggle, panel, buttons, choose) {
    const HUB = document.createElement('span');
    HUB.className = 'gk-emote-hub';
    panel.append(HUB);
    panel.popover = 'manual';
    const EVENTS = new AbortController();
    const OPTIONS = { signal: EVENTS.signal };
    let gesture = null;
    let selected = -1;
    function highlight(index) {
        if (selected !== -1) {
            delete buttons[selected].dataset.selected;
        }
        selected = index;
        if (index !== -1) {
            buttons[index].dataset.selected = 'true';
        }
        HUB.textContent = index === -1 ? '취소' : buttons[index].title;
    }
    function close() {
        const ID = gesture?.id;
        gesture = null;
        if (ID != null && toggle.hasPointerCapture(ID)) {
            toggle.releasePointerCapture(ID);
        }
        if (!panel.hidden) {
            panel.hidePopover();
            panel.hidden = true;
            toggle.setAttribute('aria-expanded', 'false');
            highlight(-1);
        }
    }
    function open(x, y) {
        const DIRECTIONS = layout(x, y, buttons);
        HUB.style.left = x + 'px';
        HUB.style.top = y + 'px';
        highlight(-1);
        panel.hidden = false;
        panel.showPopover();
        toggle.setAttribute('aria-expanded', 'true');
        return DIRECTIONS;
    }
    function move(event) {
        if (gesture?.id !== event.pointerId) {
            return;
        }
        event.stopPropagation();
        const X = event.clientX - gesture.x;
        const Y = event.clientY - gesture.y;
        const LENGTH = Math.hypot(X, Y);
        let next = -1;
        let best = 0;
        if (LENGTH >= SELECT_DISTANCE) {
            for (const [INDEX, DIR] of gesture.directions.entries()) {
                const DOT = (X * DIR.dx + Y * DIR.dy) / LENGTH;
                if (DOT >= DIR.minDot && DOT > best) {
                    next = INDEX;
                    best = DOT;
                }
            }
        }
        if (next !== selected) {
            highlight(next);
        }
    }
    panel.addEventListener(
        'click',
        (event) => {
            if (gesture) {
                event.stopPropagation();
            }
        },
        { ...OPTIONS, capture: true },
    );
    toggle.addEventListener(
        'pointerdown',
        (event) => {
            if (gesture || toggle.disabled || event.button !== 0) {
                return;
            }
            toggle.setPointerCapture(event.pointerId);
            gesture = {
                id: event.pointerId,
                x: event.clientX,
                y: event.clientY,
                directions: open(event.clientX, event.clientY),
            };
        },
        OPTIONS,
    );
    // 드래그 뒤 브라우저의 스크롤 관성이 다음 HUD 탭을 삼키지 않도록 합니다.
    toggle.addEventListener(
        'touchmove',
        (event) => {
            if (gesture && event.cancelable) {
                event.preventDefault();
            }
        },
        { ...OPTIONS, passive: false },
    );
    toggle.addEventListener('pointermove', move, OPTIONS);
    toggle.addEventListener(
        'pointerup',
        (event) => {
            if (gesture?.id !== event.pointerId) {
                return;
            }
            move(event);
            const INDEX = selected;
            close();
            if (INDEX !== -1) {
                choose(INDEX);
            }
        },
        OPTIONS,
    );
    function cancel(event) {
        if (gesture?.id === event.pointerId) {
            close();
        }
    }
    toggle.addEventListener('pointercancel', cancel, OPTIONS);
    toggle.addEventListener('lostpointercapture', cancel, OPTIONS);
    toggle.addEventListener('contextmenu', (event) => event.preventDefault(), OPTIONS);
    // 키보드 및 보조기기 활성화만 별도 선택 모드로 엽니다.
    toggle.addEventListener(
        'click',
        (event) => {
            if (event.detail !== 0 || gesture) {
                return;
            }
            if (!panel.hidden) {
                close();
                return;
            }
            const BOX = toggle.getBoundingClientRect();
            open(BOX.left + BOX.width / 2, BOX.top + BOX.height / 2);
            buttons[0].focus({ preventScroll: true });
        },
        OPTIONS,
    );
    window.addEventListener(
        'keydown',
        (event) => {
            if (event.key === 'Escape' && !panel.hidden) {
                event.stopPropagation();
                close();
                toggle.focus({ preventScroll: true });
            }
        },
        { ...OPTIONS, capture: true },
    );
    function outside(event) {
        if (!gesture && !panel.hidden && !panel.contains(event.target) && event.target !== toggle) {
            close();
        }
    }
    document.addEventListener('pointerdown', outside, { ...OPTIONS, capture: true });
    document.addEventListener('focusin', outside, OPTIONS);
    window.addEventListener('blur', close, OPTIONS);
    window.addEventListener('resize', close, OPTIONS);
    document.addEventListener('visibilitychange', close, OPTIONS);
    return {
        close,
        destroy() {
            close();
            EVENTS.abort();
        },
    };
}
