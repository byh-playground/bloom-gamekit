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
        CLIPS.find((c) => c.id === F.id).label +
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
    const TASK = BY_ID('task').value,
        MODE = BY_ID('mode').value,
        FORCE = Number(BY_ID('force').value);
    BY_ID('forceValue').textContent = FORCE + ' N·s';
    const OPTIONS = {
        proportion: Number(BY_ID('ratio').value),
        ball: TASK === 'ball',
        speed: TASK === 'pad' ? 0 : target.z > 0 ? -0.42 : 0.42,
        power: TASK === 'ball' && MODE !== 'off' ? 2 : 0,
        feedback: MODE === 'loop',
        control: MODE !== 'off',
        impulse: FORCE,
    };
    WORKER.postMessage({
        options: OPTIONS,
        target,
        load: Number(BY_ID('load').value) / 100,
        forced: BY_ID('forced').value,
        ...extra,
    });
}
const MODES = {
    pad: '고정 미트',
    move: '이동 미트',
    ball: '공 · 방향 점수 끔',
    aim: '공 · 방향 점수 켬',
    open: '충격 · 기본',
    control: '충격 · 잔차',
    loop: '충격 · 잔차 + 재검색',
};
function busy(value) {
    BY_ID('bench').disabled = value;
    document.querySelector('article').inert = value;
}
BY_ID('bench').onclick = () => {
    BY_ID('report').replaceChildren();
    busy(true);
    WORKER.postMessage({ bench: true });
};
function report(data) {
    if (data.bench === 'end') {
        busy(false);
        BY_ID('bench').textContent = '7종 벤치 다시 실행';
        return;
    }
    const NAME = MODES[data.bench];
    if (data.progress) {
        BY_ID('bench').textContent = NAME + ' · ' + data.progress + '/100';
        return;
    }
    const ROW = document.createElement('p');
    const VALUE = ['ball', 'aim'].includes(data.bench)
        ? '전방 1 m/s 초과 ' + data.forward + '회'
        : '거리 ' + data.cm.toFixed(2) + ' cm';
    const EXTRA = ['open', 'control', 'loop'].includes(data.bench)
        ? ' · 몸통 RMS ' + data.rms.toFixed(2) + ' cm · 전환 ' + data.changes + '회'
        : '';
    ROW.textContent =
        NAME +
        ' · 접촉 ' +
        data.hits +
        '/100 · ' +
        VALUE +
        EXTRA +
        ' · 기술과 발 조합 ' +
        data.actions +
        '/8 · P95 ' +
        data.p95.toFixed(1) +
        ' ms';
    BY_ID('report').append(ROW);
}
function fail(message) {
    busy(false);
    STATUS.textContent = message;
}
WORKER.onerror = () => fail('추론 워커 실행 실패');
WORKER.onmessage = ({ data }) => {
    if (data.bench) {
        report(data);
        return;
    }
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
    if (data.loaded) {
        BY_ID('report').replaceChildren();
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
        D.textContent = C.label + ' · ' + (R.side === -1 ? '왼발' : '오른발') + '  ' + R.score.toFixed(3);
        BY_ID('scores').append(D);
    }
    const LABEL = CLIPS.find((c) => c.id === data.start).label;
    const CHANGE = data.queries ? '재검색 ' + LABEL + ' → ' + data.clip.label : '첫 선택 유지';
    const METRIC = data.options.ball ? '공 전방 속도 (m/s)' : '몸통 좌우 오차 RMS (cm)';
    const BASE = data.options.ball ? '방향 점수 끔' : '보조 정책 끔';
    BY_ID('stats').textContent =
        CHANGE + ' · ' + METRIC + ' · ' + BASE + ' ' + data.baseline.toFixed(2) + ' / 현재 ' + data.value.toFixed(2);
    BY_ID('modelInfo').textContent =
        (data.loaded ? '불러옴' : '추론') + ' · ' + data.width + '노드 · 1회 물리 포함 ' + data.cost.toFixed(1) + ' ms';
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
function demo(task, force) {
    target = { ...DEFAULT };
    BY_ID('depth').value = 12;
    BY_ID('load').value = 50;
    BY_ID('force').value = force;
    BY_ID('task').value = task;
    BY_ID('mode').value = force ? 'loop' : 'control';
    if (force) {
        target.y = 0.32;
    }
    BY_ID('ratio').value = '0.5';
    BY_ID('forced').value = '';
    send();
}
BY_ID('reset').onclick = () => demo('pad', 0);
BY_ID('pushDemo').onclick = () => demo('pad', -48);
BY_ID('ballDemo').onclick = () => demo('ball', 0);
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
for (const ID of ['load', 'depth', 'forced', 'force', 'task', 'mode', 'ratio']) {
    BY_ID(ID).onchange = () => send();
}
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
send();
