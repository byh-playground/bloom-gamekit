import { createRoomSession, profiles } from '../../../../dist/rollback.js';
import { createNostrDynamicRoom } from '../../../../dist/transport.js';
import { createValueCodec } from '../../../../dist/deterministic.js';
import { createLoop, createDeadlineScheduler } from '../../../../dist/simloop.js';
class RollbackAvailabilityMainSession {
    #codec;
    #keys;
    #status;
    #canvas;
    #ctx;
    #session;
    #room;
    #loop;
    #scheduler;
    #animation;
    #state;
    #lastEvent;
    start() {
        this.#codec = createValueCodec();
        this.#keys = new Set();
        this.#status = document.querySelector('#status');
        this.#canvas = document.querySelector('#view');
        this.#ctx = this.#canvas.getContext('2d');

        this.#lastEvent = '';

        document.querySelector('#host').onclick = () => this.#connect('host');
        document.querySelector('#join').onclick = () => this.#connect('join');
        document.querySelector('#leave').onclick = async () => {
            try {
                await this.#session.leave();
                this.#scheduler.stop();
                cancelAnimationFrame(this.#animation);
                this.#loop.stop();
                this.#display();
            } catch (error) {
                this.#status.textContent = error.message;
            }
        };
        window.addEventListener('keydown', (e) => {
            if (e.key.startsWith('Arrow')) {
                e.preventDefault();
                this.#keys.add(e.key);
                if (this.#scheduler?.running) {
                    this.#loop.observeInput(performance.now());
                }
            }
        });
        window.addEventListener('keyup', (e) => {
            this.#keys.delete(e.key);
            if (this.#scheduler?.running) {
                this.#loop.observeInput(performance.now());
            }
        });
        window.addEventListener('blur', () => this.#loop?.releaseInput());
        document.addEventListener('visibilitychange', () => {
            if (document.hidden) {
                this.#loop?.releaseInput();
            } else if (this.#scheduler?.running) {
                this.#loop.resetTiming();
                this.#scheduler.rebase();
                this.#scheduler.wake();
            }
        });
        window.addEventListener('pagehide', () => {
            this.#scheduler?.stop();
            cancelAnimationFrame(this.#animation);
            this.#loop?.stop();
            this.#session?.close();
        });

        return;
    }
    #display = () => {
        this.#ctx.clearRect(0, 0, this.#canvas.width, this.#canvas.height);
        if (this.#state) {
            for (const [I, ID] of this.#state.players.entries()) {
                this.#ctx.fillStyle = this.#state.activePlayers.includes(ID) ? '#007c70' : '#7f888b';
                this.#ctx.beginPath();
                this.#ctx.arc(this.#state.positions[ID], 40 + I * 36, 12, 0, Math.PI * 2);
                this.#ctx.fill();
                this.#ctx.fillText(ID.slice(0, 8), 16, 45 + I * 36);
            }
        }
        if (this.#session) {
            this.#status.textContent = `상태: ${this.#session.status} / tick: ${this.#session.tick}\n방 소유자: ${this.#session.roomOwnerId}\n시뮬레이션 coordinator: ${this.#session.coordinatorId}\n활성: ${this.#session.activePlayers.length}/${this.#session.players.length}\n${this.#lastEvent}`;
        }
    };
    #connect = async (role) => {
        const OWNER = this;
        document.querySelector('#host').disabled = document.querySelector('#join').disabled = true;
        document.querySelector('#simulation').disabled = document.querySelector('#policy').disabled = true;
        try {
            this.#room = await createNostrDynamicRoom({
                role,
                room: document.querySelector('#code').value,
                namespace: 'bloom-gamekit-availability-example',
                maxPlayers: 4,
            });
            this.#state = {
                tick: 0,
                epoch: -1,
                players: [],
                activePlayers: [],
                positions: {},
            };
            const ADAPTER = {
                saveInto: (out) => this.#codec.encodeInto(this.#state, out),
                load: (data) => {
                    this.#state = this.#codec.decode(data);
                },
                validateSnapshot: (data, { tick }) => {
                    try {
                        const CANDIDATE = this.#codec.decode(data);
                        return (
                            CANDIDATE.tick === tick &&
                            CANDIDATE.players.every((id) => Number.isFinite(CANDIDATE.positions[id]))
                        );
                    } catch {
                        return false;
                    }
                },
                applyMembership(change) {
                    OWNER.#state.tick = change.tick;
                    OWNER.#state.epoch = change.epoch;
                    OWNER.#state.players = [...change.players];
                    OWNER.#state.activePlayers = [...(change.activePlayers ?? change.players)];
                    for (const ID of change.joined) {
                        OWNER.#state.positions[ID] = 100;
                    }
                    for (const ID of change.left) {
                        delete OWNER.#state.positions[ID];
                    }
                },
                step({ tick, inputs }) {
                    for (const FRAME of inputs) {
                        OWNER.#state.positions[FRAME.playerId] = Math.max(
                            70,
                            Math.min(
                                730,
                                OWNER.#state.positions[FRAME.playerId] +
                                    (FRAME.input[0] === 1 ? -4 : FRAME.input[0] === 2 ? 4 : 0),
                            ),
                        );
                    }
                    OWNER.#state.tick = tick + 1;
                },
            };
            this.#session = createRoomSession({
                mode: 'online',
                room: this.#room,
                adapter: ADAPTER,
                inputSize: 1,
                simulationVersion: 'availability-example-v1',
                profile:
                    document.querySelector('#simulation').value === 'rollback' ? profiles.action : profiles.lockstep,
                membership: {
                    maxPlayers: 4,
                },
                roomOwnerId: this.#room.coordinatorId,
                availability: {
                    mode: document.querySelector('#policy').value,
                    autoTransfer: {
                        enabled: true,
                    },
                },
                onEvent: (event) => {
                    this.#lastEvent = `${event.type} ${event.reason ?? ''}`;
                },
            });
            this.#loop = createLoop({
                session: this.#session,
                getInput: () =>
                    new Uint8Array([this.#keys.has('ArrowLeft') ? 1 : this.#keys.has('ArrowRight') ? 2 : 0]),
                render: this.#display,
                onInputRelease: () => this.#keys.clear(),
                onError: (error) => {
                    this.#status.textContent = error.message;
                },
            });
            // Device maintenance runs at its own cadence; the loop retains the configured simulation TPS.
            this.#scheduler = createDeadlineScheduler({
                getIntervalMs: () => 1000 / 60,
                pulse: (timestamp) => {
                    this.#loop.pollInput(timestamp);
                    this.#loop.pulse(timestamp, {
                        render: false,
                        input: false,
                    });
                },
                onGap: () => this.#loop.resetTiming(),
            });
            // rAF에서도 밀린 틱을 진행합니다. 타이머만 믿으면 터치 직후처럼 타이머가 늦어지는 때 멈춥니다.
            const RENDER = (timestamp) => {
                this.#loop.frame(timestamp);
                this.#animation = requestAnimationFrame(RENDER);
            };
            this.#animation = requestAnimationFrame(RENDER);
            this.#scheduler.start();
            document.querySelector('#leave').disabled = false;
        } catch (error) {
            this.#status.textContent = error.message;
            this.#room?.close();
            document.querySelector('#simulation').disabled = document.querySelector('#policy').disabled = false;
            document.querySelector('#host').disabled = document.querySelector('#join').disabled = false;
        }
    };
}

new RollbackAvailabilityMainSession().start();
