// 진단 시에만 생성한다. 엔진/렌더러를 변경·호출하지 않으며 소유권이 바뀌는 배열을 즉시 스냅샷한다.
export function createMotionTraceRecorder(provenance, ...args) {
    return new MotionTraceRecorder().open(provenance, ...args);
}
class MotionTraceRecorder {
    #maxSamples;
    #trace;
    #count;
    open(provenance, { maxSamples = 10000, contactCoverage = 'unknown' } = {}) {
        this.#maxSamples = maxSamples;

        if (!Number.isInteger(this.#maxSamples) || this.#maxSamples < 1) {
            throw new RangeError('maxSamples');
        }
        if (!['complete', 'unknown'].includes(contactCoverage)) {
            throw new TypeError('contactCoverage');
        }
        this.#trace = {
            version: 1,
            provenance: structuredClone(provenance),
            sim: [],
            frames: [],
            events: [],
            contacts: [],
            inputs: [],
            contactCoverage,
            overflow: false,
        };
        this.#count = 0;

        return {
            sim: this.#sim,
            frame: this.#frame,
            event: this.#event,
            contact: this.#contact,
            input: this.#input,
            snapshot: this.#snapshot,
        };
    }
    #append(channel, sample) {
        if (this.#count >= this.#maxSamples) {
            this.#trace.overflow = true;
            return false;
        }
        this.#trace[channel].push(structuredClone(sample));
        this.#count++;
        return true;
    }
    #sim = (s) => this.#append('sim', s);
    #frame = (s) => this.#append('frames', s);
    #event = (e) => this.#append('events', e);
    #contact = (e) => this.#append('contacts', e);
    #input = (i) => this.#append('inputs', i);
    #snapshot = () => structuredClone(this.#trace);
}
