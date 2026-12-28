import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import { dirname, relative, resolve, sep } from 'node:path';
import { assertStandaloneSimulationRuntime, SIMULATION_ASSET_MARKER, within } from './release-graph.js';

class SimulationAssets {
    static assetBytes(input, name, pin) {
        const BYTES = pin ? input?.bytes : input;
        if (!(BYTES instanceof Uint8Array) || !BYTES.byteLength) {
            throw new TypeError('Expected bytes for ' + name);
        }
        const HASH = createHash('sha256').update(BYTES).digest('hex');
        if (pin && HASH !== input.sha256) {
            throw new Error('GameKit simulation bundle hash mismatch: ' + name);
        }
        return { name: name + '-' + HASH + '.js', bytes: BYTES };
    }

    static childPath(out, input) {
        if (typeof input !== 'string' || !input) {
            throw new TypeError('Expected simulation asset path');
        }
        const CHILD = resolve(out, input);
        if (!within(out, CHILD) || CHILD === out) {
            throw new Error('Simulation assets must stay inside out');
        }
        return CHILD;
    }

    static entryReference(entry, file) {
        const REFERENCE = relative(dirname(entry), file).split(sep).join('/');
        return REFERENCE.startsWith('../') ? REFERENCE : './' + REFERENCE;
    }

    static async readOptional(file) {
        try {
            return await readFile(file);
        } catch (error) {
            if (error.code !== 'ENOENT') {
                throw error;
            }
            return null;
        }
    }

    /** Publish an already bundled same-origin simulation runtime beside a verified GameKit host and worker. */
    static async buildPwaSimulationAssets({ out, assetDirectory, entry, runtime, host, worker, check = false }) {
        if (typeof out !== 'string' || !out || typeof check !== 'boolean') {
            throw new TypeError('Expected out and check');
        }
        const ROOT = resolve(out);
        const DIRECTORY = SimulationAssets.childPath(ROOT, assetDirectory);
        const ENTRY = SimulationAssets.childPath(ROOT, entry);
        if (!ENTRY.endsWith('.js') || GENERATED.test(ENTRY.split(sep).at(-1))) {
            throw new Error('Expected a separate simulation entry module ending in .js');
        }
        const HOST = SimulationAssets.assetBytes(host, 'simulation-host', true);
        const WORKER = SimulationAssets.assetBytes(worker, 'simulation-host-worker', true);
        const RUNTIME = SimulationAssets.assetBytes(runtime, 'simulation-runtime', false);
        assertStandaloneSimulationRuntime(Buffer.from(RUNTIME.bytes).toString('utf8'));
        const REFERENCE = ({ name }) =>
            JSON.stringify(SimulationAssets.entryReference(ENTRY, resolve(DIRECTORY, name)));
        const ENTRY_BYTES = Buffer.from(
            [
                SIMULATION_ASSET_MARKER,
                'export * from ' + REFERENCE(HOST) + ';',
                'export const workerUrl = new URL(' + REFERENCE(WORKER) + ', import.meta.url);',
                'export const runtimeModuleUrl = new URL(' + REFERENCE(RUNTIME) + ', import.meta.url);',
                '',
            ].join('\n'),
        );
        const FILES = new Map([HOST, WORKER, RUNTIME].map(({ name, bytes }) => [resolve(DIRECTORY, name), bytes]));
        FILES.set(ENTRY, ENTRY_BYTES);
        if (!check) {
            await mkdir(DIRECTORY, { recursive: true });
            await mkdir(dirname(ENTRY), { recursive: true });
        }
        const CHANGED = [];
        for (const [FILE, BYTES] of FILES) {
            const PREVIOUS = await SimulationAssets.readOptional(FILE);
            if (PREVIOUS?.equals(BYTES)) {
                continue;
            }
            if (check) {
                throw new Error('Outdated simulation asset: ' + relative(ROOT, FILE));
            }
            await writeFile(FILE, BYTES);
            CHANGED.push(relative(ROOT, FILE).split(sep).join('/'));
        }
        for (const NAME of await readdir(DIRECTORY)) {
            const FILE = resolve(DIRECTORY, NAME);
            if (!GENERATED.test(NAME) || FILES.has(FILE)) {
                continue;
            }
            if (check) {
                throw new Error('Stale simulation asset: ' + relative(ROOT, FILE));
            }
            await unlink(FILE);
            CHANGED.push(relative(ROOT, FILE).split(sep).join('/'));
        }
        return { changed: CHANGED };
    }
}
const BUILD_PWA_SIMULATION_ASSETS = SimulationAssets.buildPwaSimulationAssets;
export { BUILD_PWA_SIMULATION_ASSETS as buildPwaSimulationAssets };
const GENERATED = /^(simulation-host(?:-worker)?|simulation-runtime)-[0-9a-f]{64}[.]js$/;
