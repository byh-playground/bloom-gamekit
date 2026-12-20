import { createValueCodec } from '/dist/deterministic.js';
import { createSimulationPacketTransport } from '/dist/simulation-host.js';

export function createSimulationRuntime(io) {
    const LINKS = new Map();
    const CODEC = createValueCodec({ format: 'binary' });
    const SAMPLE = CODEC.encode({ tick: 1, label: '첫 조작' });
    io.publish((frame) => {
        frame[0] = SAMPLE.byteLength;
        frame.set(SAMPLE, 1);
    });
    return {
        command(command) {
            if (command.type === 'attach') {
                const LINK = createSimulationPacketTransport({
                    id: command.id,
                    post: io.emit,
                    maxInFlightBytes: command.credit,
                });
                LINK.subscribe((bytes) => io.emit({ type: 'received', bytes: [...bytes] }));
                LINK.subscribeStatus((state) => io.emit({ type: 'status', state }));
                LINKS.set(command.id, LINK);
            } else if (command.type === 'close-link') {
                LINKS.get(command.id)?.close();
            } else if (command.type === 'send') {
                const LINK = LINKS.get(command.id);
                const FIRST = LINK.send(new Uint8Array(command.first));
                const SECOND = LINK.send(new Uint8Array(command.second));
                io.emit({
                    type: 'credit',
                    first: FIRST,
                    second: SECOND,
                    pending: LINK.bufferedAmount,
                });
            } else {
                LINKS.get(command.id)?.receive(command);
            }
        },
        close() {
            for (const LINK of LINKS.values()) {
                LINK.close();
            }
            LINKS.clear();
        },
    };
}
