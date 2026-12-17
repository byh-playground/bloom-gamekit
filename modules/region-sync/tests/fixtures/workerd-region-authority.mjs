import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { arch, platform, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { clearTimeout, setTimeout } from 'node:timers';
import { fileURLToPath, URL } from 'node:url';
import { build } from 'esbuild';
import { createValueCodec } from '../../../deterministic/value-codec.js';

const FIXTURE_ROOT = fileURLToPath(new URL('../../../../', import.meta.url));
const BUNDLES = new Map();
const WORKER_ENTRY = `
import { DurableObject } from 'cloudflare:workers';
import { createValueCodec } from './modules/deterministic/value-codec.js';
import {
    createCloudflareRegionHostAuthority,
    createCloudflareRegionAuthorityRpc,
} from './modules/game-server/adapters/cloudflare/index.js';

const CODEC = createValueCodec({ maxBytes: 2 * 1024 * 1024, maxDepth: 16, maxEntries: 32768 });
export class FixtureRoom extends DurableObject {
    fetch(request) {
        const SETTINGS = JSON.parse(this.env.SETTINGS);
        const AUTHORITY = createCloudflareRegionHostAuthority(this.ctx.storage, {
            leaseMs: SETTINGS.leaseMs,
            reserveGraceMs: SETTINGS.reserveGraceMs,
            fallbackHostId: 'worker',
        });
        const PATH = new URL(request.url).pathname;
        if (PATH === '/fixture-admin') {
            if (request.method !== 'POST' || request.headers.get('authorization') !== SETTINGS.adminToken) {
                return new Response(null, { status: 403 });
            }
            return this.admin(request, AUTHORITY, SETTINGS);
        }
        if (PATH !== '/authority') {
            return new Response(null, { status: 404 });
        }
        const RPC = createCloudflareRegionAuthorityRpc({
            authority: AUTHORITY,
            admit: (request) => {
                const MATCH = SETTINGS.sessions.find(([token]) => token === request.headers.get('authorization'));
                return MATCH ? { roomId: SETTINGS.roomId, playerId: MATCH[1] } : null;
            },
        });
        return RPC(request);
    }
    async admin(request, authority, settings) {
        const [OP, ...ARGS] = CODEC.decode(new Uint8Array(await request.arrayBuffer()));
        let result;
        switch (OP) {
            case 'open':
                if (ARGS[0]?.id !== settings.roomId ||
                    JSON.stringify(ARGS[0]?.players) !== JSON.stringify(settings.players)) {
                    return new Response(null, { status: 403 });
                }
                result = await authority.open(ARGS[0]);
                break;
            case 'setStandby':
                result = await authority.setStandby(...ARGS);
                break;
            case 'recover':
                result = await authority.recover(...ARGS);
                break;
            case 'commitFallback':
                // This guarded fixture control simulates Worker-local sequencing,
                // not an admitted user's public commit capability.
                result = await authority.commit('worker', ARGS[0]);
                break;
            default:
                return new Response(null, { status: 400 });
        }
        return new Response(CODEC.encode(result), { headers: { 'content-type': 'application/octet-stream' } });
    }
}
export default {
    fetch(request, env) {
        return env.ROOM.get(env.ROOM.idFromName('one-fixture-room')).fetch(request);
    },
};
`;

function bundle(root) {
    let artifact = BUNDLES.get(root);
    if (!artifact) {
        artifact = build({
            bundle: true,
            write: false,
            format: 'esm',
            external: ['cloudflare:workers'],
            stdin: { contents: WORKER_ENTRY, resolveDir: root, sourcefile: 'fixture-entry.js' },
        }).then(({ outputFiles }) => outputFiles[0].contents);
        BUNDLES.set(root, artifact);
    }
    return artifact;
}

function config(settings) {
    return `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
    (name = "authority", worker = (
      compatibilityDate = "2026-01-10",
      modules = [(name = "entry.js", esModule = embed "entry.js")],
      bindings = [
        (name = "ROOM", durableObjectNamespace = (className = "FixtureRoom")),
        (name = "SETTINGS", text = ${JSON.stringify(JSON.stringify(settings))})
      ],
      durableObjectNamespaces = [(className = "FixtureRoom", uniqueKey = "gamekit-star-browser", enableSql = true)],
      durableObjectStorage = (localDisk = "disk")
    )),
    (name = "disk", disk = (path = "disk", writable = true))
  ],
  sockets = [(name = "http", address = "127.0.0.1:0", http = (), service = "authority")]
);
`;
}

function listenPort(process, explain) {
    const LINES = createInterface({ input: process.stdio[3] });
    return new Promise((resolve, reject) => {
        function fail(error) {
            clearTimeout(TIMER);
            LINES.close();
            reject(error);
        }
        const TIMER = setTimeout(
            () => fail(new Error('Workerd did not announce its loopback listener' + explain())),
            8000,
        );
        process.once('error', fail);
        process.once('exit', (code) =>
            fail(new Error('Workerd exited before announcing its listener: ' + code + explain())),
        );
        LINES.on('line', (line) => {
            try {
                const MESSAGE = JSON.parse(line);
                if (MESSAGE.event === 'listen' && MESSAGE.socket === 'http' && Number.isInteger(MESSAGE.port)) {
                    clearTimeout(TIMER);
                    LINES.close();
                    resolve(MESSAGE.port);
                }
            } catch (error) {
                fail(error);
            }
        });
    });
}

export async function startWorkerdRegionAuthority({
    root = FIXTURE_ROOT,
    leaseMs,
    reserveGraceMs,
    players,
    roomId,
} = {}) {
    const ROOT = resolve(root);
    if (
        !Array.isArray(players) ||
        players.length < 2 ||
        players.some((id) => typeof id !== 'string' || !id || id === 'worker') ||
        new Set(players).size !== players.length ||
        typeof roomId !== 'string' ||
        !roomId
    ) {
        throw new TypeError('A single fixture room and distinct player IDs are required');
    }
    const ADMIN_TOKEN = randomBytes(24).toString('hex');
    const SESSIONS = new Map(players.map((id) => [id, randomBytes(24).toString('hex')]));
    const SETTINGS = {
        roomId,
        players,
        leaseMs,
        reserveGraceMs,
        adminToken: ADMIN_TOKEN,
        sessions: [...SESSIONS].map(([id, token]) => [token, id]),
    };
    const DIR = await mkdtemp(join(tmpdir(), 'gamekit-region-do-'));
    let workerd;
    let stopped;
    let closing;
    function close() {
        closing ??= (async () => {
            if (workerd && workerd.exitCode === null && workerd.signalCode === null) {
                workerd.kill('SIGTERM');
                const KILL = setTimeout(() => workerd.kill('SIGKILL'), 2500);
                await stopped;
                clearTimeout(KILL);
            }
            await rm(DIR, { recursive: true, force: true });
        })();
        return closing;
    }
    try {
        await Promise.all([
            mkdir(join(DIR, 'disk')),
            writeFile(join(DIR, 'entry.js'), await bundle(ROOT)),
            writeFile(join(DIR, 'workerd.capnp'), config(SETTINGS), { mode: 0o600 }),
        ]);
        // CI installs locked packages with lifecycle scripts off. Use the
        // platform binary directly rather than relying on Workerd postinstall.
        const PLATFORM = platform();
        const ARCH = arch() === 'x64' ? '64' : arch();
        const NATIVE = resolve(
            ROOT,
            'node_modules/@cloudflare/workerd-' + (PLATFORM === 'win32' ? 'windows' : PLATFORM) + '-' + ARCH,
            'bin',
            PLATFORM === 'win32' ? 'workerd.exe' : 'workerd',
        );
        workerd = spawn(NATIVE, ['serve', 'workerd.capnp', '--control-fd', '3'], {
            cwd: DIR,
            stdio: ['ignore', 'ignore', 'pipe', 'pipe'],
        });
        let stderr = '';
        workerd.stderr.setEncoding('utf8');
        workerd.stderr.on('data', (chunk) => {
            stderr = (stderr + chunk).slice(-4096);
        });
        const EXPLAIN = () => {
            let message = stderr;
            for (const TOKEN of [ADMIN_TOKEN, ...SESSIONS.values()]) {
                message = message.replaceAll(TOKEN, '[redacted fixture nonce]');
            }
            return message ? '\n' + message.trim() : '';
        };
        stopped = new Promise((done) => {
            workerd.once('close', done);
            workerd.once('error', done);
        });
        const ENDPOINT = `http://127.0.0.1:${await listenPort(workerd, EXPLAIN)}`;
        const CODEC = createValueCodec({ maxBytes: 2 * 1024 * 1024, maxDepth: 16, maxEntries: 32_768 });
        async function request(path, token, envelope, rejectAsFenced = false) {
            const RESPONSE = await globalThis.fetch(ENDPOINT + path, {
                method: 'POST',
                headers: {
                    'content-type': 'application/octet-stream',
                    ...(token ? { authorization: token } : {}),
                },
                body: CODEC.encode(envelope),
                signal: globalThis.AbortSignal.timeout(5000),
            });
            if (RESPONSE.status === 403 && rejectAsFenced) {
                return { status: 'fenced' };
            }
            if (!RESPONSE.ok) {
                throw new Error('Fixture authority RPC returned HTTP ' + RESPONSE.status);
            }
            return CODEC.decode(new Uint8Array(await RESPONSE.arrayBuffer()));
        }
        const ADMIN = (...envelope) => request('/fixture-admin', ADMIN_TOKEN, envelope);
        return Object.freeze({
            open: (assignment) => ADMIN('open', assignment),
            setStandby: (epoch, id) => ADMIN('setStandby', epoch, id),
            recover: (epoch, readiness = {}) => ADMIN('recover', epoch, readiness),
            commit: (playerId, packet) =>
                playerId === 'worker'
                    ? ADMIN('commitFallback', packet)
                    : request('/authority', SESSIONS.get(playerId), ['commit', packet], true),
            async readBatch(tick, playerId) {
                const RESULT = await request('/authority', SESSIONS.get(playerId), ['read', tick]);
                if (RESULT.status === 'batch') {
                    return { group: RESULT.group, packet: RESULT.packet };
                }
                if (RESULT.status === 'checkpoint-required') {
                    throw new Error('Fixture client cannot replay across a compacted checkpoint');
                }
                return null;
            },
            close,
        });
    } catch (error) {
        await close();
        throw error;
    }
}
