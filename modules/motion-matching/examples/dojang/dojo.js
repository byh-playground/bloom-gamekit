import { createScene } from './scene.js';
class MotionMatchingDojangDojoSession {
    #id;
    #hud;
    #scene;
    #sim;
    #state;
    #paused;
    #busy;
    #reset;
    #push;
    #pushIndex;
    #jump;
    #target;
    #stamp;
    #keys;
    #stick;
    start() {
        this.#id = (id) => document.getElementById(id);
        const CANVAS = document.querySelector('canvas');
        this.#hud = this.#id('result');
        this.#scene = createScene(CANVAS);
        const SOURCE = globalThis.__motionLabSource;
        this.#sim = new Worker(
            SOURCE ? URL.createObjectURL(new Blob([SOURCE], { type: 'text/javascript' })) : './worker.js',
            {
                type: SOURCE ? 'classic' : 'module',
            },
        );
        this.#state = null;
        this.#paused = false;
        this.#busy = false;
        this.#reset = false;
        this.#push = null;
        this.#pushIndex = 0;
        this.#jump = false;
        this.#target = null;
        this.#stamp = 0;
        let mark;
        let announced = 0;
        let until = 0;
        this.#keys = new Set();
        this.#stick = { x: 0, z: 0, id: null };

        this.#id('pause').onclick = () => this.#pause(!this.#paused);
        this.#id('reset').onclick = () => {
            this.#pause(false);
            this.#reset = true;
            this.#pushIndex = 0;
            mark = null;
            announced = 0;
            until = 0;
        };
        window.addEventListener('blur', this.#clear);
        document.addEventListener('visibilitychange', () => {
            if (document.hidden) {
                this.#pause(true);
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
                    this.#id('reset').click();
                } else if (e.code === 'KeyP') {
                    this.#pause(!this.#paused);
                } else if (!this.#paused) {
                    if (e.code === 'Space') {
                        this.#jump = true;
                    }
                    if (e.code === 'KeyE') {
                        this.#id('heavy').click();
                    }
                    if (e.code === 'KeyQ') {
                        this.#id('push').click();
                    }
                    this.#keys.add(e.code);
                }
            }
        });
        window.addEventListener('keyup', (e) => this.#keys.delete(e.code));
        CANVAS.onpointerdown = (e) => {
            if (!this.#state || this.#paused || e.button !== 0) {
                return;
            }
            CANVAS.focus();
            this.#target = this.#scene.target(e.clientX, e.clientY, this.#state);
            mark = { point: this.#target, end: this.#state.clock + 0.67 };
        };

        this.#id('stick').onpointerdown = (e) => {
            if (this.#paused) {
                return;
            }
            this.#stick.id = e.pointerId;
            e.currentTarget.setPointerCapture(e.pointerId);
            this.#joystick(e);
        };
        this.#id('stick').onpointermove = this.#joystick;
        this.#id('stick').onlostpointercapture = (e) => {
            if (this.#stick.id === e.pointerId) {
                this.#stick.id = null;
                this.#stick.x = this.#stick.z = 0;
                this.#id('stick').firstElementChild.style.transform = '';
            }
        };

        this.#id('push').onclick = () => this.#shove(440);
        this.#id('heavy').onclick = () => this.#shove(780);
        this.#id('jump').onpointerdown = () => {
            if (!this.#paused) {
                this.#jump = true;
            }
        };

        this.#sim.onerror = this.#fail;
        this.#sim.onmessage = ({ data: f }) => {
            this.#busy = false;
            if (f.error) {
                console.error(f.error);
                this.#fail();
                return;
            }
            this.#state = f;
            this.#scene.paint(f);
            if (this.#paused) {
                return;
            }
            this.#id('hits').textContent = String(f.hits).padStart(2, '0');
            this.#id('cue').hidden = !!f.recovery || !!f.last || f.clock > 5 || !!mark;
            this.#move('cue', { ...f.bag, y: f.bag.y + 0.91 });
            this.#id('aim').hidden = !mark || mark.end <= f.clock;
            if (!this.#id('aim').hidden) {
                this.#move('aim', mark.point);
            }
            CANVAS.dataset.x = f.root[0].toFixed(3);
            CANVAS.dataset.z = f.root[2].toFixed(3);
            CANVAS.dataset.recovery = f.recovery;
            CANVAS.dataset.down = String(f.groundedFall);
            CANVAS.dataset.push = String(f.sincePush < 0.6);
            this.#id('push').classList.toggle('active', f.sincePush < 0.3);
            this.#id('push').textContent = f.sincePush < 0.3 ? '충격!' : 'Q · 충격';
            CANVAS.dataset.jumps = f.airCount;
            CANVAS.dataset.height = f.root[1].toFixed(3);
            const L = f.last;
            if (L && L.hit && announced !== L.id) {
                announced = L.id;
                until = f.clock + 0.52;
            }
            const HIT = L?.hit && f.clock < until;
            this.#hud.dataset.kind = HIT ? 'hit' : '';
            const LABEL = {
                step: '받쳐 딛기',
                fall: '넘어짐',
                rise: '일어나는 중',
                settle: '균형 회복',
                close: '거리 좁히기',
            }[f.recovery];
            this.#hud.textContent = LABEL
                ? LABEL + (f.queued ? ' · 발차기 대기' : '')
                : L && (f.phase || HIT)
                  ? (L.air ? '공중 ' : '') +
                    (L.side === 1 ? '오른발 ' : '왼발 ') +
                    L.label +
                    (HIT ? ' · 적중!' : f.phase > 0.78 && !L.hit ? ' · 빗나감' : '')
                  : '';
        };

        requestAnimationFrame(this.#loop);

        return;
    }
    #clear = () => {
        this.#push = null;
        this.#keys.clear();
        this.#stick.x = this.#stick.z = 0;
        this.#stick.id = null;
        this.#id('stick').firstElementChild.style.transform = '';
        this.#jump = false;
        this.#target = null;
    };
    #pause(on) {
        this.#clear();
        this.#paused = on;
        this.#stamp = 0;
        this.#id('icon').setAttribute('d', on ? 'M8 5L18 12L8 19Z' : 'M8 5v14M16 5v14');
        this.#id('pause').setAttribute('aria-label', on ? '계속하기' : '일시 정지');
        this.#hud.textContent = on ? '일시 정지' : '';
        this.#hud.dataset.kind = '';
    }
    #joystick = (e) => {
        if (this.#stick.id !== e.pointerId) {
            return;
        }
        const B = this.#id('stick').getBoundingClientRect(),
            X = e.clientX - B.x - B.width / 2,
            Z = e.clientY - B.y - B.height / 2;
        const L = Math.max(B.width * 0.29, Math.hypot(X, Z));
        this.#stick.x = X / L;
        this.#stick.z = Z / L;
        this.#id('stick').firstElementChild.style.transform =
            'translate(' + this.#stick.x * 26 + 'px,' + this.#stick.z * 26 + 'px)';
    };
    #shove(strength) {
        if (this.#paused || !this.#state) {
            return;
        }
        const ANGLE = Math.PI + (this.#pushIndex * Math.PI) / 2;
        this.#push = { x: strength * Math.cos(ANGLE), z: strength * Math.sin(ANGLE) };
        this.#pushIndex = (this.#pushIndex + 1) % 4;
    }
    #move(id, point) {
        const [X, Y] = this.#scene.project(point);
        this.#id(id).style.left = X + 'px';
        this.#id(id).style.top = Y + 'px';
    }
    #fail = () => {
        this.#paused = true;
        this.#hud.textContent = '실행 오류 · 새로고침해 주세요';
    };
    #loop = (now) => {
        requestAnimationFrame(this.#loop);
        if (this.#paused || this.#busy) {
            return;
        }
        this.#busy = true;
        this.#sim.postMessage({
            x: Number(this.#keys.has('KeyD')) - Number(this.#keys.has('KeyA')) + this.#stick.x,
            z: Number(this.#keys.has('KeyS')) - Number(this.#keys.has('KeyW')) + this.#stick.z,
            push: this.#push,
            jump: this.#jump,
            target: this.#target,
            reset: this.#reset,
            dt: this.#stamp && !this.#reset ? (now - this.#stamp) / 1000 : 1 / 60,
        });
        this.#push = null;
        this.#stamp = now;
        this.#reset = false;
        this.#jump = false;
        this.#target = null;
    };
}

new MotionMatchingDojangDojoSession().start();
