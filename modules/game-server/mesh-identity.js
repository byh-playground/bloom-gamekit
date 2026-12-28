class MeshIdentityRules {
    static identifier(value) {
        return typeof value === 'string' && value.length > 0 && value.length <= 128;
    }

    static validBinding(data) {
        return (
            MeshIdentityRules.identifier(data?.controlSeat) &&
            MeshIdentityRules.identifier(data?.playerId) &&
            Number.isSafeInteger(data?.index) &&
            data.index >= 0 &&
            data.index < 256 &&
            Number.isSafeInteger(data?.connection) &&
            data.connection > 0 &&
            Number.isSafeInteger(data.activeAt) &&
            data.activeAt >= 0
        );
    }

    /** 인증된 제어 소켓과 시뮬레이션 좌석을 방 단위로 연결하고 같은 세대의 RTC 협상만 전달합니다. */
    static createMeshIdentity(options) {
        return new MeshIdentity(options);
    }
}
const CREATE_MESH_IDENTITY = MeshIdentityRules.createMeshIdentity;
export { CREATE_MESH_IDENTITY as createMeshIdentity };
const SIGNAL_MAX = 65_536;
const SIGNALS = new Set(['offer', 'answer', 'ice', 'bye']);

// 제어 소켓의 신원만 확인합니다. 입력 내용과 확정 기록의 검증은 시뮬레이션 계층이 맡습니다.
class MeshIdentity {
    #authority;
    #roomId;
    #authSeat;
    #socketForSeat;
    #send;
    #signalType;
    #epoch = null;
    #bindings = new Map();

    constructor({ authority, roomId, authSeat, socketForSeat, send, signalType = 'mesh-signal' }) {
        this.#authority = authority;
        this.#roomId = roomId;
        this.#authSeat = authSeat;
        this.#socketForSeat = socketForSeat;
        this.#send = send;
        this.#signalType = signalType;
    }
    #current() {
        const OWNER = this.#authority();
        if (
            !OWNER ||
            OWNER.roomId !== this.#roomId ||
            !Number.isSafeInteger(OWNER.epoch) ||
            OWNER.epoch < 1 ||
            (this.#epoch !== null && OWNER.epoch < this.#epoch)
        ) {
            return null;
        }
        if (OWNER.epoch !== this.#epoch) {
            this.#bindings.clear();
            this.#epoch = OWNER.epoch;
        }
        return OWNER;
    }
    bind(ownerSocket, packet) {
        const ACTIVE = this.#current();
        if (
            !ACTIVE ||
            ACTIVE.socket !== ownerSocket ||
            packet?.roomId !== this.#roomId ||
            packet.epoch !== this.#epoch ||
            !MeshIdentityRules.validBinding(packet.binding)
        ) {
            return false;
        }
        const NEXT = packet.binding;
        if (this.#authSeat(this.#socketForSeat(NEXT.controlSeat)) !== NEXT.controlSeat) {
            return false;
        }
        const OLD = this.#bindings.get(NEXT.controlSeat);
        if (OLD && (NEXT.connection <= OLD.connection || NEXT.playerId !== OLD.playerId || NEXT.index !== OLD.index)) {
            return false;
        }
        for (const ENTRY of this.#bindings.values()) {
            if (
                ENTRY.controlSeat !== NEXT.controlSeat &&
                (ENTRY.playerId === NEXT.playerId || ENTRY.index === NEXT.index)
            ) {
                return false;
            }
        }
        this.#bindings.set(
            NEXT.controlSeat,
            Object.freeze({
                controlSeat: NEXT.controlSeat,
                playerId: NEXT.playerId,
                index: NEXT.index,
                connection: NEXT.connection,
                activeAt: NEXT.activeAt,
                active: true,
            }),
        );
        return true;
    }
    signal(socket, packet) {
        if (
            !this.#current() ||
            packet?.roomId !== this.#roomId ||
            packet.epoch !== this.#epoch ||
            !SIGNALS.has(packet.message?.type) ||
            !MeshIdentityRules.identifier(packet.to)
        ) {
            return false;
        }
        const FROM = this.#authSeat(socket);
        const SOURCE = this.#bindings.get(FROM);
        const DESTINATION = this.#bindings.get(packet.to);
        if (
            !SOURCE?.active ||
            !DESTINATION?.active ||
            SOURCE === DESTINATION ||
            this.#socketForSeat(FROM) !== socket ||
            SOURCE.connection !== packet.fromConnection ||
            DESTINATION.connection !== packet.toConnection ||
            (packet.message.type === 'offer' && SOURCE.index >= DESTINATION.index) ||
            (packet.message.type === 'answer' && SOURCE.index <= DESTINATION.index) ||
            JSON.stringify(packet.message).length > SIGNAL_MAX
        ) {
            return false;
        }
        const TARGET = this.#socketForSeat(DESTINATION.controlSeat);
        if (!TARGET || this.#authSeat(TARGET) !== DESTINATION.controlSeat) {
            return false;
        }
        return this.#send(TARGET, {
            type: this.#signalType,
            roomId: this.#roomId,
            epoch: this.#epoch,
            from: SOURCE.controlSeat,
            to: DESTINATION.controlSeat,
            fromConnection: SOURCE.connection,
            toConnection: DESTINATION.connection,
            message: packet.message,
        });
    }
    unbind(socket, connection) {
        if (!this.#current()) {
            return false;
        }
        const SEAT = this.#authSeat(socket);
        const ENTRY = this.#bindings.get(SEAT);
        if (!ENTRY || ENTRY.connection !== connection || this.#socketForSeat(SEAT) !== socket) {
            return false;
        }
        // 재접속 전의 신호가 새 좌석에 전달되지 않도록 세대가 바뀔 때까지 기존 연결 번호와 인덱스를 보존합니다.
        this.#bindings.set(SEAT, Object.freeze({ ...ENTRY, active: false }));
        return true;
    }
    snapshot() {
        return this.#current()
            ? [...this.#bindings.values()].filter((entry) => entry.active).sort((a, b) => a.index - b.index)
            : [];
    }
}
