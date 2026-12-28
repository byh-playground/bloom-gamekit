import { checkDuration, replayTimeline } from './timeline.js';
import { decodeGameReplay } from '../metrics/game-replay.js';

class Player {
    static presentation(record, describe, timeline) {
        const TRACK = timeline ? timeline(record) : replayTimeline(record.replay);
        const { seconds: SECONDS, events: EVENTS, truncated: TRUNCATED } = TRACK;
        if (!Array.isArray(EVENTS) || typeof TRUNCATED !== 'boolean') {
            throw new TypeError('replay timeline');
        }
        checkDuration(SECONDS, EVENTS.length);
        let previous = 0;
        const ITEMS = EVENTS.map((event) => {
            const { time: TIME, tick: TICK, action: ACTION } = event;
            const LABEL = timeline ? event.label : describe(event, record);
            if (
                !Number.isFinite(TIME) ||
                TIME < previous ||
                TIME > SECONDS ||
                !Number.isSafeInteger(TICK) ||
                TICK < 0 ||
                typeof ACTION !== 'boolean' ||
                typeof LABEL !== 'string' ||
                LABEL.length > 256
            ) {
                throw new TypeError('replay event');
            }
            previous = TIME;
            return { time: TIME, tick: TICK, action: ACTION, label: LABEL };
        });
        return { type: 'timeline', protocol: PROTOCOL, seconds: SECONDS, events: ITEMS, truncated: TRUNCATED };
    }

    /** 전용 Worker 하나가 한 경기를 재생합니다. 게임이 검증을 마친 뒤부터만 화면을 전달합니다. */
    static installReplayPlayer(options, ...args) {
        return new ReplayPlayer().open(options, ...args);
    }
}
const INSTALL_REPLAY_PLAYER = Player.installReplayPlayer;
export { INSTALL_REPLAY_PLAYER as installReplayPlayer };
const PROTOCOL = 1;

class ReplayPlayer {
    #describe;
    #timeline;
    #simulate;
    #draw;
    #width;
    #height;
    #legend;
    #opened;
    #duration;
    #requested;
    #canvas;
    #result;
    open({ describe, timeline, simulate, draw, width, height, legend = '' }) {
        this.#describe = describe;
        this.#timeline = timeline;
        this.#simulate = simulate;
        this.#draw = draw;
        this.#width = width;
        this.#height = height;
        this.#legend = legend;

        this.#opened = false;
        this.#duration = 0;
        this.#requested = 0;
        this.#canvas = null;

        self.onmessage = ({ data }) => {
            if (data?.protocol !== PROTOCOL) {
                return;
            }
            if (data.type === 'open' && !this.#opened) {
                this.#opened = true;
                void this.#open(data.record);
            } else if (data.type === 'seek' && this.#opened && Number.isFinite(data.seconds)) {
                this.#requested = Math.max(0, Math.min(this.#duration, data.seconds));
                this.#frame();
            }
        };
    }
    #fail(code) {
        this.#canvas = null;
        this.#result = undefined;
        self.postMessage({ type: 'error', protocol: PROTOCOL, code });
    }
    #frame() {
        if (!this.#canvas) {
            return;
        }
        try {
            (0, this.#draw)(this.#canvas, this.#result, this.#requested);
            const BITMAP = this.#canvas.transferToImageBitmap();
            self.postMessage({ type: 'frame', protocol: PROTOCOL, bitmap: BITMAP }, [BITMAP]);
        } catch {
            this.#fail('simulation');
        }
    }
    async #open(input) {
        let record;
        try {
            record = { ...input, replay: await decodeGameReplay(input.replay) };
            const TRACK = Player.presentation(record, this.#describe, this.#timeline);
            this.#duration = TRACK.seconds;
            self.postMessage(TRACK);
        } catch {
            this.#fail('format');
            return;
        }
        try {
            this.#result = await (0, this.#simulate)(record);
            this.#canvas = new OffscreenCanvas(this.#width, this.#height);
            self.postMessage({ type: 'ready', protocol: PROTOCOL, legend: this.#legend });
            this.#frame();
        } catch (error) {
            this.#fail(error?.message === 'hash' ? 'hash' : 'simulation');
        }
    }
}
