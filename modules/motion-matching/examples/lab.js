import { createView } from './view.js';
import { CLIPS } from './clips.js';
class MotionMatchingLabSession {
    #worker;
    #time;
    #status;
    #default;
    #target;
    #result;
    #animation;
    #slow;
    #trace;
    #view;
    #modes;
    start() {
        const CANVAS = document.querySelector('canvas');
        const SOURCE = globalThis.__motionLabSource;
        const URL_WORKER = SOURCE
            ? URL.createObjectURL(new Blob([SOURCE], { type: 'text/javascript' }))
            : './worker.js';
        this.#worker = new Worker(URL_WORKER, { type: 'module' });
        this.#time = this.#byId('time');
        this.#status = this.#byId('status');
        this.#default = { x: 0.7, y: 0.38, z: 0.12 };
        this.#target = { ...this.#default };
        this.#slow = true;
        this.#trace = true;

        this.#view = createView(CANVAS, (point) => {
            this.#target = point;
            this.#byId('depth').value = Math.round(point.z * 100);
            this.#send();
        });

        this.#modes = {
            pad: '고정 미트',
            move: '이동 미트',
            ball: '공 · 방향 점수 끔',
            aim: '공 · 방향 점수 켬',
            open: '충격 · 기본',
            control: '충격 · 잔차',
            loop: '충격 · 잔차 + 재검색',
        };

        this.#byId('bench').onclick = () => {
            this.#byId('report').replaceChildren();
            this.#busy(true);
            this.#worker.postMessage({ bench: true });
        };

        this.#worker.onerror = () => this.#fail('추론 워커 실행 실패');
        this.#worker.onmessage = ({ data }) => {
            if (data.bench) {
                this.#report(data);
                return;
            }
            if (data.failure) {
                this.#fail(data.failure);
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
                this.#byId('report').replaceChildren();
            }
            this.#result = data;

            this.#time.max = this.#result.frames.length - 1;
            this.#status.textContent =
                (data.hit ? '접촉' : '빗나감') + ' · 최소 거리 ' + (data.error * 100).toFixed(1) + ' cm';
            this.#byId('scores').replaceChildren();
            for (const C of CLIPS) {
                const R = data.ranked.find((r) => r.id === C.id),
                    D = document.createElement('div');
                D.className = 'row';
                D.style.setProperty('--score', Math.max(0, R.score * 100) + '%');
                D.textContent = C.label + ' · ' + (R.side === -1 ? '왼발' : '오른발') + '  ' + R.score.toFixed(3);
                this.#byId('scores').append(D);
            }
            const LABEL = CLIPS.find((c) => c.id === data.start).label;
            const CHANGE = data.queries ? '재검색 ' + LABEL + ' → ' + data.clip.label : '첫 선택 유지';
            const METRIC = data.options.ball ? '공 전방 속도 (m/s)' : '몸통 좌우 오차 RMS (cm)';
            const BASE = data.options.ball ? '방향 점수 끔' : '보조 정책 끔';
            this.#byId('stats').textContent =
                CHANGE +
                ' · ' +
                METRIC +
                ' · ' +
                BASE +
                ' ' +
                data.baseline.toFixed(2) +
                ' / 현재 ' +
                data.value.toFixed(2);
            this.#byId('modelInfo').textContent =
                (data.loaded ? '불러옴' : '추론') +
                ' · ' +
                data.width +
                '노드 · 1회 물리 포함 ' +
                data.cost.toFixed(1) +
                ' ms';
            this.#play();
        };
        for (const C of CLIPS) {
            this.#byId('forced').add(new Option(C.label, C.id));
        }

        this.#byId('angle').onclick = () => this.#view.angle(0.6, 0.31);
        this.#byId('top').onclick = () => this.#view.angle(0.15, 1.38);
        this.#byId('front').onclick = () => this.#view.angle(1.56, 0.18);
        this.#byId('plus').onclick = () => this.#view.zoom(1.18);
        this.#byId('minus').onclick = () => this.#view.zoom(1 / 1.18);
        for (const BUTTON of document.querySelectorAll('[data-kick]')) {
            BUTTON.onclick = () => {
                this.#byId('forced').value = BUTTON.dataset.kick;
                this.#send();
            };
        }
        this.#byId('play').onclick = this.#play;

        this.#byId('reset').onclick = () => this.#demo('pad', 0);
        this.#byId('pushDemo').onclick = () => this.#demo('pad', -48);
        this.#byId('ballDemo').onclick = () => this.#demo('ball', 0);
        this.#byId('slow').onclick = () => {
            this.#slow = !this.#slow;
            this.#byId('slow').textContent = this.#slow ? '속도 ×0.25' : '속도 ×1';
            this.#play();
        };
        this.#byId('trace').onclick = () => {
            this.#trace = !this.#trace;
            this.#byId('trace').textContent = this.#trace ? '궤적 숨기기' : '궤적 표시';
            if (this.#result) {
                this.#draw(Number(this.#time.value));
            }
        };
        this.#time.oninput = () => {
            cancelAnimationFrame(this.#animation);
            if (this.#result) {
                this.#draw(Number(this.#time.value));
            }
        };
        for (const ID of ['load', 'depth', 'forced', 'force', 'task', 'mode', 'ratio']) {
            this.#byId(ID).onchange = () => this.#send();
        }
        this.#byId('save').onclick = () => this.#worker.postMessage({ save: true });
        this.#byId('open').onclick = () => this.#byId('file').click();
        this.#byId('file').onchange = async (e) => {
            try {
                const FILE = e.target.files[0];
                if (!FILE) {
                    return;
                }
                if (FILE.size > 2000000) {
                    throw new Error('모델 크기 초과');
                }
                this.#send({ model: JSON.parse(await FILE.text()) });
            } catch {
                this.#fail('모델 파일을 확인하세요');
            } finally {
                e.target.value = '';
            }
        };
        this.#send();

        return;
    }
    #byId(id) {
        return document.getElementById(id);
    }
    #draw(i) {
        this.#time.value = i;
        this.#view.show(this.#result, i, this.#trace);
        const F = this.#result.frames[i];
        this.#byId('frame').textContent =
            CLIPS.find((c) => c.id === F.id).label +
            ' · ' +
            (this.#result.side === -1 ? '왼발' : '오른발') +
            ' · ' +
            Math.round(F.phase * 100) +
            '% · ' +
            (F.grounded ? '지지발 접지' : '지지발 이탈');
    }
    #play = () => {
        const OWNER = this;
        if (!this.#result) {
            return;
        }
        cancelAnimationFrame(this.#animation);
        const START = performance.now();
        function tick(now) {
            const I = Math.max(
                0,
                Math.min(OWNER.#result.frames.length - 1, Math.floor(((now - START) * 0.12) / (OWNER.#slow ? 4 : 1))),
            );
            OWNER.#draw(I);
            if (I < OWNER.#result.frames.length - 1) {
                OWNER.#animation = requestAnimationFrame(tick);
            }
        }
        this.#animation = requestAnimationFrame(tick);
    };
    #send(extra = {}) {
        cancelAnimationFrame(this.#animation);
        this.#byId('loadValue').textContent = this.#byId('load').value + '%';
        this.#target.z = Number(this.#byId('depth').value) / 100;
        this.#byId('depthValue').textContent = Math.round(this.#target.z * 100) + ' cm';
        const TASK = this.#byId('task').value,
            MODE = this.#byId('mode').value,
            FORCE = Number(this.#byId('force').value);
        this.#byId('forceValue').textContent = FORCE + ' N·s';
        const OPTIONS = {
            proportion: Number(this.#byId('ratio').value),
            ball: TASK === 'ball',
            speed: TASK === 'pad' ? 0 : this.#target.z > 0 ? -0.42 : 0.42,
            power: TASK === 'ball' && MODE !== 'off' ? 2 : 0,
            feedback: MODE === 'loop',
            control: MODE !== 'off',
            impulse: FORCE,
        };
        this.#worker.postMessage({
            options: OPTIONS,
            target: this.#target,
            load: Number(this.#byId('load').value) / 100,
            forced: this.#byId('forced').value,
            ...extra,
        });
    }
    #busy(value) {
        this.#byId('bench').disabled = value;
        document.querySelector('article').inert = value;
    }
    #report(data) {
        if (data.bench === 'end') {
            this.#busy(false);
            this.#byId('bench').textContent = '7종 벤치 다시 실행';
            return;
        }
        const NAME = this.#modes[data.bench];
        if (data.progress) {
            this.#byId('bench').textContent = NAME + ' · ' + data.progress + '/100';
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
        this.#byId('report').append(ROW);
    }
    #fail(message) {
        this.#busy(false);
        this.#status.textContent = message;
    }
    #demo(task, force) {
        this.#target = { ...this.#default };
        this.#byId('depth').value = 12;
        this.#byId('load').value = 50;
        this.#byId('force').value = force;
        this.#byId('task').value = task;
        this.#byId('mode').value = force ? 'loop' : 'control';
        if (force) {
            this.#target.y = 0.32;
        }
        this.#byId('ratio').value = '0.5';
        this.#byId('forced').value = '';
        this.#send();
    }
}

new MotionMatchingLabSession().start();
