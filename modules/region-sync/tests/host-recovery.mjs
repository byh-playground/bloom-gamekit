import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';

import { RegionInputHost } from '../core.js';

const GROUP = { id: 'raid', epoch: 4, hostId: 'relay', hostKind: 'server', players: ['B', 'A'] };
const OPTIONS = { reservationWindowTicks: 8 };
const BASE = { group: GROUP, nextTick: 5, options: OPTIONS };
const BYTE = Uint8Array.of(42);

function digest(raw) {
    return createHash('sha256').update(raw).digest('hex');
}

function prepareHost() {
    const HOST = new RegionInputHost({ group: GROUP, tick: 4, options: OPTIONS });
    HOST.authorizePlayerAt('C', 5);
    HOST.authorizePlayerAt('D', 8);
    assert.equal(HOST.reserve('A', 1, BYTE, 4), 'accepted');
    assert.equal(HOST.reserve('B', 4, BYTE, 4), 'accepted');
    assert.equal(HOST.seal(5).commands.length, 2);
    assert.equal(HOST.reserve('C', 2, BYTE, 7), 'accepted');
    assert.equal(HOST.reserve('A', 2, BYTE, 7), 'accepted');
    assert.equal(HOST.reserve('B', 5, BYTE, 6), 'accepted');
    HOST.stopAt(9);
    return HOST;
}

test('fenced same-epoch round-trip preserves accepted order, high-water state and scheduled admissions', async () => {
    const HOST = prepareHost();
    const RAW = HOST.captureRecovery();
    const COPY = await RegionInputHost.restoreRecovery(RAW, { ...BASE, sha256: digest(RAW) });
    assert.equal(COPY.captureRecovery(), RAW);
    assert.deepEqual(COPY.readOpenReservations(), HOST.readOpenReservations());
    assert.deepEqual(
        COPY.readOpenReservations().map(({ tick, order }) => [tick, order]),
        [
            [6, 0],
            [7, 0],
            [7, 1],
        ],
    );
    for (const CANDIDATE of [HOST, COPY]) {
        assert.equal(CANDIDATE.playerIndex('C'), 2);
        assert.equal(CANDIDATE.playerIndex('D'), 3);
        assert.equal(CANDIDATE.reserve('C', 2, BYTE, 7), 'sequence');
        assert.equal(CANDIDATE.reserve('A', 3, BYTE, 6), 'tick-order');
        assert.equal(CANDIDATE.reserve('A', 3, BYTE, 9), 'boundary');
        assert.equal(CANDIDATE.reserve('D', 0, BYTE, 8), 'inactive');
        assert.equal(CANDIDATE.reserve('A', 3, BYTE, 8), 'accepted');
    }
    assert.deepEqual(COPY.seal(8), HOST.seal(8));
    assert.equal(COPY.reserve('D', 0, BYTE, 8), 'accepted');
    assert.equal(HOST.reserve('D', 0, BYTE, 8), 'accepted');
    assert.deepEqual(COPY.seal(9), HOST.seal(9));
    assert.throws(() => COPY.seal(10), /Invalid region seal range/);
});

test('a recovered empty boundary keeps the sequence high-water of already sealed input', async () => {
    const HOST = new RegionInputHost({ group: GROUP });
    assert.equal(HOST.submit('A', 13, BYTE), 2);
    HOST.seal(3);
    const RAW = HOST.captureRecovery();
    const COPY = await RegionInputHost.restoreRecovery(RAW, {
        group: GROUP,
        nextTick: 3,
        sha256: digest(RAW),
    });
    assert.equal(COPY.submit('A', 13, BYTE), false);
    assert.equal(COPY.submit('A', 14, BYTE), 5);
    assert.equal(HOST.submit('A', 14, BYTE), 5);
    assert.deepEqual(COPY.seal(6), HOST.seal(6));
});

test('rejects mutated bytes, wrong expected epoch or cursor, and invalid canonical state', async () => {
    const RAW = prepareHost().captureRecovery();
    const PROOF = { ...BASE, sha256: digest(RAW) };
    const TAMPERED = RAW.replace('42', '43');
    await assert.rejects(RegionInputHost.restoreRecovery(TAMPERED, PROOF), /digest mismatch/);
    await assert.rejects(
        RegionInputHost.restoreRecovery(RAW, { ...PROOF, group: { ...GROUP, epoch: 5 } }),
        /epoch/,
    );
    await assert.rejects(
        RegionInputHost.restoreRecovery(RAW, { ...PROOF, nextTick: 4 }),
        /boundary/,
    );

    const MUTATED = JSON.parse(RAW);
    MUTATED.pending[0][3][0] = 300;
    const BAD = JSON.stringify(MUTATED);
    await assert.rejects(
        RegionInputHost.restoreRecovery(BAD, { ...BASE, sha256: digest(BAD) }),
        /pending byte/,
    );

    const NONCANONICAL = RAW + '\n';
    await assert.rejects(
        RegionInputHost.restoreRecovery(NONCANONICAL, { ...BASE, sha256: digest(NONCANONICAL) }),
        /canonical/,
    );
});
