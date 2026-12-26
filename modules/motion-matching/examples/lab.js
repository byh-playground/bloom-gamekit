import { CLIPS } from './taekwondo.js';
const BY_ID = (id) => document.getElementById(id);
const CANVAS = document.querySelector('canvas'),
    CTX = CANVAS.getContext('2d');
const SOURCE = globalThis.__motionLabSource;
const URL_WORKER = SOURCE ? URL.createObjectURL(new Blob([SOURCE], { type: 'text/javascript' })) : './worker.js';
const WORKER = new Worker(URL_WORKER, { type: 'module' });
const TIME = BY_ID('time'),
    STATUS = BY_ID('status'),
    DEFAULT = { x: 0.7, y: 0.38, z: 0.12 };
let target = { ...DEFAULT },
    result,
    animation,
    slow = false,
    trace = true;
const SCALE = 345,
    OX = 480,
    OY = 462;
function map(p) {
    return [OX + SCALE * p.x, OY - SCALE * p.y];
}
function line(points, color, width, dash = []) {
    CTX.beginPath();
    CTX.setLineDash(dash);
    CTX.strokeStyle = color;
    CTX.lineWidth = width;
    CTX.lineCap = 'round';
    CTX.lineJoin = 'round';
    for (const [X, Y] of points) {
        CTX.lineTo(X, Y);
    }
    CTX.stroke();
    CTX.setLineDash([]);
}
function dot(p, r, color) {
    CTX.beginPath();
    CTX.arc(...p, r, 0, Math.PI * 2);
    CTX.fillStyle = color;
    CTX.fill();
}
function label(s, x, y, color = '#e3f6ea') {
    CTX.fillStyle = color;
    CTX.font = 'bold 31px system-ui';
    CTX.fillText(s, x, y);
}
function draw(i) {
    const FRAME = result.frames[i],
        HIP = [OX, OY],
        M = map(target);
    TIME.value = i;
    CTX.fillStyle = '#102c2b';
    CTX.fillRect(0, 0, 1200, 900);
    for (let k = -6; k <= 9; k++) {
        line(
            [
                [OX + k * 80, 80],
                [OX + k * 80, 805],
            ],
            '#21413d',
            2,
        );
    }
    for (let k = 0; k < 10; k++) {
        line(
            [
                [0, OY + (k - 5) * 80],
                [1200, OY + (k - 5) * 80],
            ],
            '#21413d',
            2,
        );
    }
    line(
        [
            [0, 805],
            [1200, 805],
        ],
        '#74988a',
        4,
    );
    label(result.clip.label + '  /  ' + (result.side === 1 ? '왼발' : '오른발'), 40, 58);
    label(Math.round((i * 1000) / 120) + ' ms', 988, 58);
    const SHOULDER = [OX + FRAME.lean * 340, OY - 215];
    const WHITE = '#f0f3e8',
        DARK = '#91b7b2',
        GREEN = '#6be0b3',
        GOLD = '#ffd273';
    line([HIP, [465, 621], [426, 782]], DARK, 52);
    line(
        [
            [420, 787],
            [475, 787],
        ],
        DARK,
        30,
    );
    line([HIP, SHOULDER], WHITE, 102);
    dot([SHOULDER[0], SHOULDER[1] - 93], 51, '#e7b995');
    line(
        [
            [SHOULDER[0] - 38, 224],
            [SHOULDER[0] + 40, 224],
        ],
        '#0e1e21',
        22,
    );
    line([SHOULDER, [SHOULDER[0] + 54, 365], [SHOULDER[0] + 100, 244]], DARK, 40);
    dot([SHOULDER[0] + 100, 236], 27, WHITE);
    line(
        [
            [OX - 51, OY - 28],
            [OX + 48, OY - 28],
        ],
        '#15222a',
        26,
    );
    line([HIP, map(FRAME.knee), map(FRAME.foot)], WHITE, 55);
    dot(map(FRAME.knee), 17, '#41b48c');
    if (trace) {
        for (const F of result.frames.filter((_, j) => j % 14 === 0)) {
            line([HIP, map(F.knee), map(F.foot)], '#92e0c142', 7);
        }
        line(
            result.frames.map((f) => map(f.aim)),
            GOLD,
            5,
            [10, 12],
        );
        line(
            result.frames.slice(0, i + 1).map((f) => map(f.foot)),
            GREEN,
            7,
        );
        label('목표 자세', 42, 865, GOLD);
        label('실제 발끝', 240, 865, GREEN);
    }
    dot(M, 0.12 * SCALE, FRAME.error <= 0.12 ? GREEN : '#ff815a');
    dot(M, 26, '#142a29');
    dot(M, 10, '#ffb18e');
    dot(map(FRAME.foot), 22, GREEN);
    label('간격 ' + Math.round(FRAME.error * 100) + ' cm', 925, 865);
}
function play() {
    if (!result) {
        return;
    }
    cancelAnimationFrame(animation);
    const START = performance.now();
    function tick(now) {
        const I = Math.max(0, Math.min(result.frames.length - 1, Math.floor(((now - START) * 0.12) / (slow ? 4 : 1))));
        draw(I);
        if (I < result.frames.length - 1) {
            animation = requestAnimationFrame(tick);
        }
    }
    animation = requestAnimationFrame(tick);
}
function send(extra = {}) {
    cancelAnimationFrame(animation);
    BY_ID('loadValue').textContent = BY_ID('load').value + '%';
    target.z = Number(BY_ID('depth').value) / 100;
    BY_ID('depthValue').textContent = Math.round(target.z * 100) + ' cm';
    WORKER.postMessage({ target, load: Number(BY_ID('load').value) / 100, forced: BY_ID('forced').value, ...extra });
}
function fail(message) {
    STATUS.textContent = message;
    BY_ID('train').disabled = false;
}
WORKER.onerror = () => fail('학습 워커 실행 실패');
WORKER.onmessage = ({ data }) => {
    if (data.failure) {
        fail(data.failure);
        return;
    }
    if (data.model) {
        const A = document.createElement('a');
        A.href = URL.createObjectURL(new Blob([JSON.stringify(data.model)], { type: 'application/json' }));
        A.download = 'taekwondo.json';
        A.click();
        setTimeout(() => URL.revokeObjectURL(A.href), 1000);
        return;
    }
    result = data;
    TIME.max = result.frames.length - 1;
    STATUS.textContent = (data.hit ? '접촉' : '빗나감') + ' · 최소 거리 ' + (data.error * 100).toFixed(1) + ' cm';
    BY_ID('scores').replaceChildren();
    for (const C of CLIPS) {
        const R = data.ranked.find((r) => r.id === C.id),
            D = document.createElement('div');
        D.className = 'row';
        D.style.setProperty('--score', Math.max(0, R.score * 100) + '%');
        D.textContent = C.label + ' · ' + (R.side === 1 ? '왼발' : '오른발') + '  ' + R.score.toFixed(3);
        BY_ID('scores').append(D);
    }
    const S = data.stats;
    BY_ID('stats').textContent =
        '고정 표적 ' +
        S.count +
        '개 · 기준 12노드 ' +
        data.baseline.hits +
        '회 → 현재 ' +
        data.width +
        '노드 ' +
        S.hits +
        '회 접촉 · 평균 오차 ' +
        (S.meanError * 100).toFixed(1) +
        ' cm · 교사 일치 ' +
        (100 * S.agreement).toFixed(1) +
        '%';
    BY_ID('train').disabled = false;
    play();
};
for (const C of CLIPS) {
    BY_ID('forced').add(new Option(C.label, C.id));
}
CANVAS.onpointerdown = (e) => {
    const B = CANVAS.getBoundingClientRect();
    target.x = (((e.clientX - B.left) * 1200) / B.width - OX) / SCALE;
    target.y = (OY - ((e.clientY - B.top) * 900) / B.height) / SCALE;
    send();
};
BY_ID('play').onclick = play;
BY_ID('reset').onclick = () => {
    target = { ...DEFAULT };
    BY_ID('depth').value = 12;
    BY_ID('load').value = 50;
    BY_ID('forced').value = '';
    send();
};
BY_ID('slow').onclick = () => {
    slow = !slow;
    BY_ID('slow').textContent = slow ? '속도 ×0.25' : '속도 ×1';
    play();
};
BY_ID('trace').onclick = () => {
    trace = !trace;
    BY_ID('trace').textContent = trace ? '궤적 숨기기' : '궤적 표시';
    if (result) {
        draw(Number(TIME.value));
    }
};
TIME.oninput = () => {
    cancelAnimationFrame(animation);
    if (result) {
        draw(Number(TIME.value));
    }
};
for (const ID of ['load', 'depth', 'forced']) {
    BY_ID(ID).onchange = () => send();
}
BY_ID('train').onclick = () => {
    BY_ID('train').disabled = true;
    STATUS.textContent = '학습 중…';
    send({ width: Number(BY_ID('width').value) });
};
BY_ID('save').onclick = () => WORKER.postMessage({ save: true });
BY_ID('open').onclick = () => BY_ID('file').click();
BY_ID('file').onchange = async (e) => {
    try {
        const FILE = e.target.files[0];
        if (!FILE) {
            return;
        }
        if (FILE.size > 2000000) {
            throw new Error('모델 크기 초과');
        }
        send({ model: JSON.parse(await FILE.text()) });
    } catch {
        fail('모델 파일을 확인하세요');
    } finally {
        e.target.value = '';
    }
};
send({ width: 48 });
