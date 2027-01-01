// The room retains its signaling, control and reconnect path. Only a new
// negotiated channel is handed off, in the same task in which it was created.
export class WorkerPacketRoute {
    static offer(connection, id, post) {
        if (!connection || !Number.isInteger(id) || id < 0 || id > 65534) {
            return false;
        }
        let channel;
        try {
            channel = connection.createDataChannel('simulation-' + id, { negotiated: true, id, ordered: true });
            if (post(channel, [channel]) !== false) {
                return true;
            }
        } catch {
            // Older browsers cannot transfer RTCDataChannel. The room remains live.
        }
        channel?.close();
        return false;
    }

    #channel;
    #ready = false;
    #seen = false;
    #next = 0;
    #onPacket;
    #limit;
    #pending;
    constructor(channel, onPacket, limit, pending = () => 0) {
        this.#pending = pending;
        this.#onPacket = onPacket;
        this.#limit = limit;
        this.#channel = channel;
        channel.binaryType = 'arraybuffer';
        channel.onmessage = ({ data }) => {
            if (data === 'probe') {
                this.#write('ack');
                this.peerReady();
            } else if (data === 'ack') {
                this.#ready = true;
            } else if (data instanceof ArrayBuffer && data.byteLength && data.byteLength <= limit) {
                this.#onPacket(new Uint8Array(data));
            }
        };
        channel.onclose = channel.onerror = () => this.close();
        channel.onopen = () => this.#probe();
    }
    // A negotiated SCTP stream may open locally before the peer creates
    // its matching ID. An early write can reset that stream permanently.
    peerReady() {
        if (!this.#seen) {
            this.#seen = true;
            this.#probe();
        }
    }
    get active() {
        return this.#ready && this.#channel.readyState === 'open';
    }
    get bufferedAmount() {
        return this.#channel?.bufferedAmount ?? 0;
    }
    #write(data) {
        if (this.#pending() + this.bufferedAmount + data.length > this.#limit) {
            return false;
        }
        try {
            this.#channel.send(data);
            return true;
        } catch {
            this.close();
            return false;
        }
    }
    #probe() {
        if (this.#seen && this.#channel?.readyState === 'open' && performance.now() >= this.#next) {
            this.#next = performance.now() + 250;
            this.#write('probe');
        }
    }
    send(bytes) {
        if (!this.active) {
            this.#probe();
            return false;
        }
        return this.bufferedAmount + bytes.length <= this.#limit && this.#write(bytes);
    }
    close() {
        this.#ready = false;
        const CHANNEL = this.#channel;
        if (CHANNEL) {
            this.#channel = null;
            CHANNEL.onopen = CHANNEL.onmessage = CHANNEL.onerror = CHANNEL.onclose = null;
            CHANNEL.close();
        }
    }
}
