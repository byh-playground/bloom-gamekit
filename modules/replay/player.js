import { checkDuration, replayTimeline } from './timeline.js';
import { decodeGameReplay } from '../metrics/game-replay.js';

const PROTOCOL = 1;

function presentation(record, describe, timeline) {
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
export function installReplayPlayer({ describe, timeline, simulate, draw, width, height, legend = '' }) {
    let opened = false;
    let duration = 0;
    let requested = 0;
    let canvas = null;
    let result;

    function fail(code) {
        canvas = null;
        result = undefined;
        self.postMessage({ type: 'error', protocol: PROTOCOL, code });
    }

    function frame() {
        if (!canvas) {
            return;
        }
        try {
            draw(canvas, result, requested);
            const BITMAP = canvas.transferToImageBitmap();
            self.postMessage({ type: 'frame', protocol: PROTOCOL, bitmap: BITMAP }, [BITMAP]);
        } catch {
            fail('simulation');
        }
    }

    async function open(input) {
        let record;
        try {
            record = { ...input, replay: await decodeGameReplay(input.replay) };
            const TRACK = presentation(record, describe, timeline);
            duration = TRACK.seconds;
            self.postMessage(TRACK);
        } catch {
            fail('format');
            return;
        }
        try {
            result = await simulate(record);
            canvas = new OffscreenCanvas(width, height);
            self.postMessage({ type: 'ready', protocol: PROTOCOL, legend });
            frame();
        } catch (error) {
            fail(error?.message === 'hash' ? 'hash' : 'simulation');
        }
    }

    self.onmessage = ({ data }) => {
        if (data?.protocol !== PROTOCOL) {
            return;
        }
        if (data.type === 'open' && !opened) {
            opened = true;
            void open(data.record);
        } else if (data.type === 'seek' && opened && Number.isFinite(data.seconds)) {
            requested = Math.max(0, Math.min(duration, data.seconds));
            frame();
        }
    };
}
