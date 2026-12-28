class ReplayChanges {
    /**
     * 확정 입력이 바뀐 지점만 읽습니다. 원본이 잘리거나 손상되면 프레임을 만들기 전에 중단합니다.
     * @param {{inputChanges: Uint8Array, inputSize: number, players: unknown[], tick: number}} segment
     */
    static *replayChanges({ inputChanges, inputSize, players, tick }) {
        if (
            !(inputChanges instanceof Uint8Array) ||
            !Number.isSafeInteger(inputSize) ||
            inputSize < 0 ||
            !Array.isArray(players) ||
            !players.length ||
            !Number.isSafeInteger(tick) ||
            tick < 0
        ) {
            throw new Error('replay segment');
        }
        let at = 0;
        let next = 0;
        while (at < inputChanges.length) {
            for (let shift = 0; ; shift += 7) {
                if (at >= inputChanges.length || shift > 49) {
                    throw new Error('replay delta');
                }
                const B = inputChanges[at++];
                next += (B & 0x7f) * 2 ** shift;
                if (B < 0x80) {
                    break;
                }
            }
            const PLAYER = inputChanges[at++];
            if (
                next >= tick ||
                PLAYER === undefined ||
                PLAYER >= players.length ||
                at + inputSize > inputChanges.length
            ) {
                throw new Error('replay input changes');
            }
            yield { tick: next, player: PLAYER, input: inputChanges.slice(at, at + inputSize) };
            at += inputSize;
        }
    }
}
const REPLAY_CHANGES = ReplayChanges.replayChanges;
export { REPLAY_CHANGES as replayChanges };
