import assert from 'node:assert/strict';
import test from 'node:test';
import { encodeMeshDirect, readMeshDirect } from '../../../dist/transport.js';
import { MeshCommandReceiver, createMeshHostCommandPort, MESH_CANONICAL_TAG } from '../../../dist/multiplayer.js';

test('A late GUEST predicts a peer, loses the next INPUT and still confirms the same bytes as the OWNER', async () => {
    const GROUP = { id: 'town', epoch: 3 };
    const OWNER = { socket: {} };
    const GUEST = {
        socket: {
            close(_code, reason) {
                throw new Error(reason);
            },
        },
    };
    const CODEC = { payloadBytes: 5, validPayload: (bytes) => bytes.length === 5 };
    const PORT = createMeshHostCommandPort({
        payloadBytes: 5,
        messagePrefix: 'town',
        connectionOf: () => 1,
        sendLocal: () => true,
    });
    PORT.startLocal(OWNER);
    PORT.startGuest(GUEST, GROUP, 8, (message) => message.boundary === 8);
    const LOCAL = [],
        REMOTE = [],
        REPAIRS = [],
        PREDICTIONS = [];
    const RECEIVER = new MeshCommandReceiver({
        epoch: 3,
        startTick: 8,
        payloadBytes: 5,
        validCommand: CODEC.validPayload,
        readBinding: (sender) => (sender === 'peer' ? { epoch: 3, playerIndex: 1, activeAt: 8 } : null),
        deliverProvisional: (row) => PREDICTIONS.push(row),
        deliverCanonical: (bytes) => REMOTE.push(bytes),
        requestExact(tick) {
            REPAIRS.push(tick);
            let result;
            PORT.receive(GUEST, { type: 'town-repair', epoch: 3, tick }, (message) => {
                result = message.payloads.map((bytes) => Uint8Array.from(bytes));
                return true;
            });
            return result;
        },
    });
    for (const TICK of [8, 9, 10]) {
        const INPUT = { tick: TICK, sequence: TICK + 1, payload: Uint8Array.of(TICK, 2, 3, 4, 5) };
        if (TICK !== 9) {
            const PREDICTED = readMeshDirect(encodeMeshDirect(INPUT, CODEC), CODEC);
            if (TICK === 10) {
                PREDICTED.payload[0] = 0;
            }
            assert.equal(RECEIVER.direct('unknown', PREDICTED), false);
            assert.equal(RECEIVER.direct('peer', PREDICTED), true);
        }
        const BROADCAST = PORT.seal({
            group: GROUP,
            canonical: { fromTick: TICK, commands: [{ playerId: 'peer', ...INPUT }] },
            playerIndex: () => 1,
        });
        BROADCAST(OWNER, (frame) => !!LOCAL.push(frame));
        const MANIFEST = await new Promise((resolve) =>
            BROADCAST(GUEST, (bytes) => {
                resolve(bytes);
                return true;
            }),
        );
        assert.equal(MANIFEST[0], MESH_CANONICAL_TAG);
        assert.equal(await RECEIVER.seal(MANIFEST.subarray(1)), true);
        assert.deepEqual(REMOTE, LOCAL);
    }
    assert.equal(LOCAL.length, 6);
    assert.deepEqual(REPAIRS, [9, 10]);
    assert.equal(PREDICTIONS.length, 2);
    RECEIVER.close();
    PORT.reset();
});
