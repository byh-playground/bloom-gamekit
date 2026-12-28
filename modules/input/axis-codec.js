// 연속 축 인풋의 양자화 코덱입니다.
//
// 소울모리(raid-input)와 곡갱이.io(input-codec)가 같은 3바이트 형태를
// 각자 구현한 패턴의 일반화입니다: 축마다 1바이트(중심 128, 스케일 127,
// 0은 무효값 예약), 마지막 바이트는 버튼 비트마스크입니다.
// held 명령은 축 상태가 바뀌었을 때만 보내고, 버튼 edge는 별도 명령으로
// 보냅니다. 양자화가 여기서 일어나므로 모든 복제본이 비트 단위로 같은
// 인풋을 적용합니다. 희소 명령 게임(핀모리·쌀콩팡)은 이 코덱이 필요 없습니다.

class AxisQuantization {
    static quantizeAxis(axis) {
        const CLAMPED = Math.min(1, Math.max(-1, Number.isFinite(axis) ? axis : 0));
        return Math.round(CENTRE + CLAMPED * SCALE);
    }

    static dequantizeAxis(byte) {
        return (byte - CENTRE) / SCALE;
    }
}
const QUANTIZE_AXIS = AxisQuantization.quantizeAxis;
const DEQUANTIZE_AXIS = AxisQuantization.dequantizeAxis;
export { QUANTIZE_AXIS as quantizeAxis, DEQUANTIZE_AXIS as dequantizeAxis };
const CENTRE = 128;
const SCALE = 127;

// axes: 축 개수(기본 2), buttons: 버튼 이름 목록(최대 8개, 비트마스크 순서)
export function createAxisInputCodec(...args) {
    return new AxisInputCodec().open(...args);
}
class AxisInputCodec {
    #axes;
    #buttons;
    #size;
    open({ axes = 2, buttons = [] } = {}) {
        this.#axes = axes;
        this.#buttons = buttons;

        if (!Number.isSafeInteger(this.#axes) || this.#axes < 1 || this.#axes > 8) {
            throw new RangeError('axes must be an integer between 1 and 8');
        }
        if (!Array.isArray(this.#buttons) || this.#buttons.length > 8) {
            throw new RangeError('buttons must be an array of at most 8 names');
        }
        this.#size = this.#axes + 1;

        return {
            size: this.#size,
            // held 축 상태 명령. 버튼 비트는 0입니다.
            encodeHeld: this.#encodeHeld,
            // 버튼 edge 명령. 축은 중심값으로 채웁니다.
            encodeEdge: this.#encodeEdge,
            // 잘못된 페이로드는 null. edge면 { edge: 이름 }, held면 { axes: [...] }.
            decode: this.#decode,
        };
    }
    #encode(values, pressed) {
        const PAYLOAD = new Uint8Array(this.#size);
        for (let i = 0; i < this.#axes; i++) {
            PAYLOAD[i] = AxisQuantization.quantizeAxis(values?.[i] ?? 0);
        }
        let mask = 0;
        for (const NAME of pressed ?? []) {
            const INDEX = this.#buttons.indexOf(NAME);
            if (INDEX < 0) {
                throw new TypeError('Unknown button ' + NAME);
            }
            mask |= 1 << INDEX;
        }
        PAYLOAD[this.#axes] = mask;
        return PAYLOAD;
    }
    #encodeHeld = (values) => {
        return this.#encode(values, []);
    };
    #encodeEdge = (button) => {
        return this.#encode([], [button]);
    };
    #decode = (payload) => {
        if (!payload || payload.length !== this.#size) {
            return null;
        }
        for (let i = 0; i < this.#axes; i++) {
            if (payload[i] === 0) {
                return null;
            }
        }
        const MASK = payload[this.#axes];
        if (MASK !== 0) {
            if (MASK & (MASK - 1)) {
                return null;
            }
            const INDEX = 31 - Math.clz32(MASK);
            if (INDEX >= this.#buttons.length) {
                return null;
            }
            return { edge: this.#buttons[INDEX] };
        }
        const VALUES = [];
        for (let i = 0; i < this.#axes; i++) {
            VALUES.push(AxisQuantization.dequantizeAxis(payload[i]));
        }
        return { axes: VALUES };
    };
}
