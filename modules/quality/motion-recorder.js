// 진단 시에만 생성한다. 엔진/렌더러를 변경·호출하지 않으며 소유권이 바뀌는 배열을 즉시 스냅샷한다.
export function createMotionTraceRecorder(provenance, { maxSamples = 10000, contactCoverage = 'unknown' } = {}) {
    if (!Number.isInteger(maxSamples) || maxSamples < 1) {
        throw new RangeError('maxSamples');
    }
    if (!['complete', 'unknown'].includes(contactCoverage)) {
        throw new TypeError('contactCoverage');
    }
    const TRACE = {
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
    let count = 0;
    function append(channel, sample) {
        if (count >= maxSamples) {
            TRACE.overflow = true;
            return false;
        }
        TRACE[channel].push(structuredClone(sample));
        count++;
        return true;
    }
    return {
        sim: (s) => append('sim', s),
        frame: (s) => append('frames', s),
        event: (e) => append('events', e),
        contact: (e) => append('contacts', e),
        input: (i) => append('inputs', i),
        snapshot: () => structuredClone(TRACE),
    };
}
