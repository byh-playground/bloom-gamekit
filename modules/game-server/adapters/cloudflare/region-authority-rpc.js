import { createValueCodec } from '../../../deterministic/value-codec.js';
import { REGION_SYNC_VERSION } from '../../../region-sync/core.js';

const CONTENT_TYPE = 'application/octet-stream';

async function readBounded(request, limit) {
    const LENGTH = request.headers.get('content-length');
    if (!request.body || (LENGTH !== null && (!/^\d+$/.test(LENGTH) || Number(LENGTH) > limit))) {
        return null;
    }
    const READER = request.body.getReader();
    const CHUNKS = [];
    let size = 0;
    try {
        while (true) {
            const { value: VALUE, done: DONE } = await READER.read();
            if (DONE) {
                break;
            }
            size += VALUE.byteLength;
            if (size > limit) {
                await READER.cancel();
                return null;
            }
            CHUNKS.push(VALUE);
        }
    } finally {
        READER.releaseLock();
    }
    const BYTES = new Uint8Array(size);
    let offset = 0;
    for (const CHUNK of CHUNKS) {
        BYTES.set(CHUNK, offset);
        offset += CHUNK.byteLength;
    }
    return BYTES;
}

/**
 * Per-room Durable Object RPC. The game supplies its verified session admission;
 * the binary message never supplies a sender or requests a promotion/compaction.
 * Use an exact DO namespace per match. This exposes no administrative controls.
 */
export function createCloudflareRegionAuthorityRpc({
    authority,
    admit,
    receiveFallbackInput,
    publishCommitted = () => {},
    onPublishError = () => {},
    maxRequestBytes = 1024 * 1024,
    maxResponseBytes = 2 * 1024 * 1024,
} = {}) {
    if (
        typeof authority?.state !== 'function' ||
        typeof authority?.commit !== 'function' ||
        typeof authority?.readCatchUp !== 'function' ||
        typeof admit !== 'function' ||
        typeof publishCommitted !== 'function' ||
        typeof onPublishError !== 'function' ||
        (receiveFallbackInput !== undefined && typeof receiveFallbackInput !== 'function') ||
        ![maxRequestBytes, maxResponseBytes].every((limit) => Number.isSafeInteger(limit) && limit > 16)
    ) {
        throw new TypeError('Invalid region authority RPC configuration');
    }
    const REQUEST = createValueCodec({ maxBytes: maxRequestBytes, maxDepth: 12, maxEntries: 16_384 });
    const RESPONSE = createValueCodec({ maxBytes: maxResponseBytes, maxDepth: 16, maxEntries: 32_768 });

    function respond(value) {
        return new Response(RESPONSE.encode(value), {
            headers: { 'content-type': CONTENT_TYPE, 'cache-control': 'no-store' },
        });
    }

    return async function fetchAuthority(request) {
        if (request.method !== 'POST') {
            return new Response(null, { status: 405, headers: { allow: 'POST' } });
        }
        const SESSION = await admit(request);
        if (typeof SESSION?.playerId !== 'string' || typeof SESSION?.roomId !== 'string') {
            return new Response(null, { status: 403 });
        }
        const CURRENT = await authority.state();
        if (!CURRENT || SESSION.roomId !== CURRENT.group.id || !CURRENT.group.players.includes(SESSION.playerId)) {
            return new Response(null, { status: 403 });
        }
        if (request.headers.get('content-type') !== CONTENT_TYPE) {
            return new Response(null, { status: 415 });
        }
        const BODY = await readBounded(request, maxRequestBytes);
        if (!BODY) {
            return new Response(null, { status: 413 });
        }
        let envelope;
        try {
            envelope = REQUEST.decode(BODY);
        } catch {
            return new Response(null, { status: 400 });
        }
        if (!Array.isArray(envelope)) {
            return new Response(null, { status: 400 });
        }
        const [OPERATION, PAYLOAD] = envelope;
        if (OPERATION === 'state' && envelope.length === 1) {
            return respond(CURRENT);
        }
        if (OPERATION === 'read' && envelope.length === 2 && Number.isSafeInteger(PAYLOAD) && PAYLOAD >= 0) {
            return respond(await authority.readCatchUp(PAYLOAD));
        }
        if (OPERATION === 'input' && envelope.length === 2 && receiveFallbackInput) {
            if (
                CURRENT.group.hostKind !== 'server' ||
                PAYLOAD?.groupId !== SESSION.roomId ||
                PAYLOAD.epoch !== CURRENT.group.epoch
            ) {
                return respond({ status: 'fenced' });
            }
            if (
                PAYLOAD.version !== REGION_SYNC_VERSION ||
                !Number.isSafeInteger(PAYLOAD.sequence) ||
                PAYLOAD.sequence < 0 ||
                !(PAYLOAD.payload instanceof Uint8Array) ||
                (Object.hasOwn(PAYLOAD, 'executeTick') &&
                    (!Number.isSafeInteger(PAYLOAD.executeTick) || PAYLOAD.executeTick < 0))
            ) {
                return new Response(null, { status: 400 });
            }
            return respond({ status: 'received', accepted: await receiveFallbackInput(SESSION.playerId, PAYLOAD) });
        }
        if (OPERATION !== 'commit' || envelope.length !== 2) {
            return new Response(null, { status: 400 });
        }
        if (CURRENT.group.hostId !== SESSION.playerId) {
            return new Response(null, { status: 403 });
        }
        let result;
        try {
            result = await authority.commit(SESSION.playerId, PAYLOAD);
        } catch (error) {
            if (error instanceof TypeError && error.message.startsWith('Invalid region authority ')) {
                return new Response(null, { status: 400 });
            }
            throw error;
        }
        if (result.status !== 'committed') {
            return respond(result);
        }
        if (result.record) {
            try {
                // Publish from the Worker after storage commits, without a host ACK
                // round trip. A peer that misses this push can pull the durable range.
                publishCommitted(result.record);
            } catch (error) {
                onPublishError(error);
            }
        }
        return respond({
            status: 'committed',
            receipt: result.receipt,
            ...(result.canonicalPacket
                ? { canonicalPacket: result.canonicalPacket, suppressed: result.suppressed }
                : {}),
        });
    };
}
