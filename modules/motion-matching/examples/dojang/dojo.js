import { createScene } from './scene.js';
const ID = (id) => document.getElementById(id),
    CANVAS = document.querySelector('canvas'),
    HUD = ID('result');
const SCENE = createScene(CANVAS);
const SOURCE = globalThis.__motionLabSource;
const SIM = new Worker(SOURCE ? URL.createObjectURL(new Blob([SOURCE], { type: 'text/javascript' })) : './worker.js', {
    type: SOURCE ? 'classic' : 'module',
});
let state = null,
    paused = false,
    busy = false,
    reset = false,
    push = null,
    pushIndex = 0,
    jump = false,
    target = null,
    stamp = 0,
    mark,
    announced = 0,
    until = 0;
const KEYS = new Set(),
    STICK = { x: 0, z: 0, id: null };
function clear() {
    push = null;
    KEYS.clear();
    STICK.x = STICK.z = 0;
    STICK.id = null;
    ID('stick').firstElementChild.style.transform = '';
    jump = false;
    target = null;
}
function pause(on) {
    clear();
    paused = on;
    stamp = 0;
    ID('icon').setAttribute('d', on ? 'M8 5L18 12L8 19Z' : 'M8 5v14M16 5v14');
    ID('pause').setAttribute('aria-label', on ? '계속하기' : '일시 정지');
    HUD.textContent = on ? '일시 정지' : '';
    HUD.dataset.kind = '';
}
ID('pause').onclick = () => pause(!paused);
ID('reset').onclick = () => {
    pause(false);
    reset = true;
    pushIndex = 0;
    mark = null;
    announced = 0;
    until = 0;
};
window.addEventListener('blur', clear);
document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
        pause(true);
    }
});
window.addEventListener('keydown', (e) => {
    if (e.ctrlKey || e.altKey || e.metaKey) {
        return;
    }
    if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'Space', 'KeyR', 'KeyP', 'KeyQ', 'KeyE'].includes(e.code)) {
        e.preventDefault();
        if (e.repeat) {
            return;
        }
        if (e.code === 'KeyR') {
            ID('reset').click();
        } else if (e.code === 'KeyP') {
            pause(!paused);
        } else if (!paused) {
            if (e.code === 'Space') {
                jump = true;
            }
            if (e.code === 'KeyE') {
                ID('heavy').click();
            }
            if (e.code === 'KeyQ') {
                ID('push').click();
            }
            KEYS.add(e.code);
        }
    }
});
window.addEventListener('keyup', (e) => KEYS.delete(e.code));
CANVAS.onpointerdown = (e) => {
    if (!state || paused || e.button !== 0) {
        return;
    }
    CANVAS.focus();
    target = SCENE.target(e.clientX, e.clientY, state);
    mark = { point: target, end: state.clock + 0.67 };
};
function joystick(e) {
    if (STICK.id !== e.pointerId) {
        return;
    }
    const B = ID('stick').getBoundingClientRect(),
        X = e.clientX - B.x - B.width / 2,
        Z = e.clientY - B.y - B.height / 2;
    const L = Math.max(B.width * 0.29, Math.hypot(X, Z));
    STICK.x = X / L;
    STICK.z = Z / L;
    ID('stick').firstElementChild.style.transform = 'translate(' + STICK.x * 26 + 'px,' + STICK.z * 26 + 'px)';
}
ID('stick').onpointerdown = (e) => {
    if (paused) {
        return;
    }
    STICK.id = e.pointerId;
    e.currentTarget.setPointerCapture(e.pointerId);
    joystick(e);
};
ID('stick').onpointermove = joystick;
ID('stick').onlostpointercapture = (e) => {
    if (STICK.id === e.pointerId) {
        STICK.id = null;
        STICK.x = STICK.z = 0;
        ID('stick').firstElementChild.style.transform = '';
    }
};
function shove(strength) {
    if (paused || !state) {
        return;
    }
    const ANGLE = Math.PI + (pushIndex * Math.PI) / 2;
    push = { x: strength * Math.cos(ANGLE), z: strength * Math.sin(ANGLE) };
    pushIndex = (pushIndex + 1) % 4;
}
ID('push').onclick = () => shove(440);
ID('heavy').onclick = () => shove(780);
ID('jump').onpointerdown = () => {
    if (!paused) {
        jump = true;
    }
};
function move(id, point) {
    const [X, Y] = SCENE.project(point);
    ID(id).style.left = X + 'px';
    ID(id).style.top = Y + 'px';
}
function fail() {
    paused = true;
    HUD.textContent = '실행 오류 · 새로고침해 주세요';
}
SIM.onerror = fail;
SIM.onmessage = ({ data: f }) => {
    busy = false;
    if (f.error) {
        console.error(f.error);
        fail();
        return;
    }
    state = f;
    SCENE.paint(f);
    if (paused) {
        return;
    }
    ID('hits').textContent = String(f.hits).padStart(2, '0');
    ID('cue').hidden = !!f.recovery || !!f.last || f.clock > 5 || !!mark;
    move('cue', { ...f.bag, y: f.bag.y + 0.91 });
    ID('aim').hidden = !mark || mark.end <= f.clock;
    if (!ID('aim').hidden) {
        move('aim', mark.point);
    }
    CANVAS.dataset.x = f.root[0].toFixed(3);
    CANVAS.dataset.z = f.root[2].toFixed(3);
    CANVAS.dataset.recovery = f.recovery;
    CANVAS.dataset.down = String(f.groundedFall);
    CANVAS.dataset.push = String(f.sincePush < 0.6);
    ID('push').classList.toggle('active', f.sincePush < 0.3);
    ID('push').textContent = f.sincePush < 0.3 ? '충격!' : 'Q · 충격';
    CANVAS.dataset.jumps = f.airCount;
    CANVAS.dataset.height = f.root[1].toFixed(3);
    const L = f.last;
    if (L && L.hit && announced !== L.id) {
        announced = L.id;
        until = f.clock + 0.52;
    }
    const HIT = L?.hit && f.clock < until;
    HUD.dataset.kind = HIT ? 'hit' : '';
    const LABEL = { step: '받쳐 딛기', fall: '넘어짐', rise: '일어나는 중', settle: '균형 회복', close: '거리 좁히기' }[
        f.recovery
    ];
    HUD.textContent = LABEL
        ? LABEL + (f.queued ? ' · 발차기 대기' : '')
        : L && (f.phase || HIT)
          ? (L.air ? '공중 ' : '') +
            (L.side === 1 ? '오른발 ' : '왼발 ') +
            L.label +
            (HIT ? ' · 적중!' : f.phase > 0.78 && !L.hit ? ' · 빗나감' : '')
          : '';
};
function loop(now) {
    requestAnimationFrame(loop);
    if (paused || busy) {
        return;
    }
    busy = true;
    SIM.postMessage({
        x: Number(KEYS.has('KeyD')) - Number(KEYS.has('KeyA')) + STICK.x,
        z: Number(KEYS.has('KeyS')) - Number(KEYS.has('KeyW')) + STICK.z,
        push,
        jump,
        target,
        reset,
        dt: stamp && !reset ? (now - stamp) / 1000 : 1 / 60,
    });
    push = null;
    stamp = now;
    reset = false;
    jump = false;
    target = null;
}
requestAnimationFrame(loop);
