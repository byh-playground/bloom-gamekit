import assert from 'node:assert/strict';
import { MessageChannel } from 'node:worker_threads';
import { setTimeout as delay } from 'node:timers/promises';
import { createRegionInputHost, createRegionInputReplica } from '../core.js';
import { createRegionInputWire } from '../input-link.js';
import { RegionRtcWitnessWire } from '../rtc-witness-wire.js';
import { RegionRtcWitnessLink, readRegionRtcSeal } from '../rtc-witness-link.js';

const MEMBERS = ['host', 'warm', 'guest', 'late', 'idle'];
const HOST = MEMBERS[0];
const GROUP = { id: 'raid', hostId: HOST, epoch: 2, hostKind: 'player', players: MEMBERS };
const OPTIONS = { maxPayloadBytes: 32 };
const SEQUENCER = createRegionInputHost({ group: GROUP, tick: 20, options: OPTIONS });
const INPUT_WIRE = createRegionInputWire(SEQUENCER);
const BATCHES = new Map();
const ENDS = new Map();
const LANES = new Map();
const ERRORS = [];
for (const ID of MEMBERS.slice(1)) {
    LANES.set(ID, new MessageChannel());
}
for (const ID of MEMBERS) {
    const HISTORY = [];
    const REPLICA = createRegionInputReplica({ group: GROUP, tick: 20, options: OPTIONS, step() {} });
    const WIRE = createRegionInputWire(REPLICA);
    const END = new RegionRtcWitnessLink({
        roomId: GROUP.id,
        epoch: GROUP.epoch,
        hostId: HOST,
        localId: ID,
        members: MEMBERS,
        nextTick: 20,
        send(to, bytes) {
            if (ID === HOST) {
                LANES.get(to).port1.postMessage(bytes);
            } else {
                LANES.get(ID).port2.postMessage(bytes);
            }
        },
        retain(record) {
            const PACKET = WIRE.readServer(record.bytes);
            if (!PACKET || PACKET.fromTick !== record.fromTick || PACKET.toTick !== record.toTick) {
                return false;
            }
            if (ID === 'late' || ID === 'idle') {
                return false;
            }
            const OLD = HISTORY.find(({ fromTick }) => fromTick === record.fromTick);
            if (OLD) {
                return Buffer.from(OLD.bytes).equals(record.bytes);
            }
            const HEAD = HISTORY.at(-1)?.toTick ?? 20;
            if (record.fromTick !== HEAD) {
                return false;
            }
            HISTORY.push(record);
            return true;
        },
    });
    BATCHES.set(ID, HISTORY);
    ENDS.set(ID, END);
    if (ID !== HOST) {
        const { port1: HOST_PORT, port2: PEER_PORT } = LANES.get(ID);
        HOST_PORT.on('message', (bytes) =>
            ENDS.get(HOST)
                .receive(ID, bytes)
                .catch((error) => ERRORS.push(error)),
        );
        PEER_PORT.on('message', (bytes) => END.receive(HOST, bytes).catch((error) => ERRORS.push(error)));
    }
}

async function waitReceipt(host) {
    for (let index = 0; index < 100; index++) {
        const RECEIPT = host.take();
        if (RECEIPT) {
            return RECEIPT;
        }
        await delay(2);
    }
    return null;
}

try {
    const PRIMARY = ENDS.get(HOST);
    const ADMITTED_TICK = SEQUENCER.submit('guest', 0, Uint8Array.of(7), 20);
    assert.equal(ADMITTED_TICK, 22);
    const BATCH = SEQUENCER.seal(ADMITTED_TICK + 1);
    const BYTES = INPUT_WIRE.batch(BATCH);
    assert.equal(await PRIMARY.prepare({ fromTick: 20, toTick: BATCH.toTick, bytes: BYTES }), true);
    assert.equal(PRIMARY.take(), null, 'sending is not acknowledgment');
    const ACK = await waitReceipt(PRIMARY);
    assert.deepEqual(ACK.holders.toSorted(), ['guest', 'host', 'warm']);
    const SEAL = PRIMARY.sealedFrame(ACK.record);
    const WIRE = new RegionRtcWitnessWire();
    assert.equal(await readRegionRtcSeal(WIRE, 'guest', GROUP, SEAL), null);
    assert.equal(await readRegionRtcSeal(WIRE, HOST, { ...GROUP, epoch: GROUP.epoch + 1 }, SEAL), null);
    assert.deepEqual((await readRegionRtcSeal(WIRE, HOST, GROUP, SEAL)).bytes, BYTES);
    const EXACT = BATCHES.get('guest')[0];
    assert.deepEqual(EXACT.bytes, BYTES);
    PRIMARY.freeze();
    ENDS.get('warm').freeze();
    assert.equal(await PRIMARY.prepare({ fromTick: 21, toTick: 22, bytes: BYTES }), false);
    assert.deepEqual(INPUT_WIRE.readServer(EXACT.bytes).commands[0].payload, Uint8Array.of(7));
    assert.equal(BATCHES.get('idle').length, 0);
    assert.deepEqual(ERRORS, []);
    console.log('Real message ports: 3 copies, exact GameKit canonical format, dual end loss, stale epoch cannot emit');
} finally {
    for (const { port1: FIRST, port2: SECOND } of LANES.values()) {
        FIRST.close();
        SECOND.close();
    }
}
