import { createView } from './view.js';
import { CLIPS } from './clips.js';
const BY_ID = (id) => document.getElementById(id);
const CANVAS = document.querySelector('canvas');
const SOURCE = globalThis.__motionLabSource;
const URL_WORKER = SOURCE ? URL.createObjectURL(new Blob([SOURCE], { type: 'text/javascript' })) : './worker.js';
const WORKER = new Worker(URL_WORKER, { type: 'module' });
const TIME = BY_ID('time'),
    STATUS = BY_ID('status'),
    DEFAULT = { x: 0.7, y: 0.38, z: 0.12 };
let target = { ...DEFAULT },
    result,
    animation,
    slow = true,
    trace = true;

const VIEW = createView(CANVAS, (point) => {
    target = point;
    BY_ID('depth').value = Math.round(point.z * 100);
    send();
});
function draw(i) {
    TIME.value = i;
    VIEW.show(result, i, trace);
    const F = result.frames[i];
    BY_ID('frame').textContent =
        result.clip.label +
        ' · ' +
        (result.side === -1 ? '왼발' : '오른발') +
        ' · ' +
        Math.round(F.phase * 100) +
        '% · ' +
        (F.grounded ? '지지발 접지' : '지지발 이탈');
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
    BY_ID('width').value = String(data.width);
    TIME.max = result.frames.length - 1;
    STATUS.textContent = (data.hit ? '접촉' : '빗나감') + ' · 최소 거리 ' + (data.error * 100).toFixed(1) + ' cm';
    BY_ID('scores').replaceChildren();
    for (const C of CLIPS) {
        const R = data.ranked.find((r) => r.id === C.id),
            D = document.createElement('div');
        D.className = 'row';
        D.style.setProperty('--score', Math.max(0, R.score * 100) + '%');
        D.textContent = C.label + ' · ' + (R.side === -1 ? '왼발' : '오른발') + '  ' + R.score.toFixed(3);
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

BY_ID('angle').onclick = () => VIEW.angle(0.6, 0.31);
BY_ID('top').onclick = () => VIEW.angle(0.15, 1.38);
BY_ID('front').onclick = () => VIEW.angle(1.56, 0.18);
BY_ID('plus').onclick = () => VIEW.zoom(1.18);
BY_ID('minus').onclick = () => VIEW.zoom(1 / 1.18);
for (const BUTTON of document.querySelectorAll('[data-kick]')) {
    BUTTON.onclick = () => {
        BY_ID('forced').value = BUTTON.dataset.kick;
        send();
    };
}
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
