// One deterministic authority used by both the module Worker and inline fallback.
const THREADED =
    typeof globalThis.WorkerGlobalScope !== 'undefined' &&
    self instanceof globalThis.WorkerGlobalScope;
if (new URL(import.meta.url).searchParams.has('slow')) {
    await new Promise((resolve) => setTimeout(resolve, 200));
}
if (!THREADED) {
    globalThis.inlineFixtureImports = (globalThis.inlineFixtureImports ?? 0) + 1;
}
export function createSimulationRuntime(io, init) {
    if (!THREADED) {
        globalThis.inlineFixtureStarts = (globalThis.inlineFixtureStarts ?? 0) + 1;
    }
    io.emit({ type: 'started', threaded: THREADED, seed: init.seed });
    let tick = 0;
    let state = init.seed >>> 0;

    if (init.failOnStart && THREADED) {
        throw new RangeError('Fixture failed after starting the Worker authority');
    }

    function step(input) {
        state = (Math.imul(state ^ (input | 0), 1664525) + 1013904223) >>> 0;
        tick += 1;
    }

    function publish() {
        return io.publish((storage) => {
            const BYTES = storage instanceof Uint8Array ? storage : new Uint8Array(storage);
            const VIEW = new DataView(BYTES.buffer, BYTES.byteOffset, BYTES.byteLength);
            VIEW.setUint32(0, tick);
            VIEW.setUint32(4, state);
            VIEW.setUint32(8, (tick ^ state) >>> 0);
            VIEW.setUint32(12, 0xabcdefff);
        });
    }

    return {
        command(command) {
            switch (command.type) {
                case 'step': {
                    step(command.input);
                    publish();
                    io.emit({ type: 'applied', sequence: command.sequence, tick, state });
                    break;
                }
                case 'burst': {
                    let published = 0;
                    for (let i = 0; i < command.count; i += 1) {
                        step(i);
                        if (publish()) {
                            published += 1;
                        }
                        io.emit({ type: 'burst', sequence: i, tick });
                    }
                    io.emit({ type: 'drained', tick, published });
                    break;
                }
                case 'ordinary-frame': {
                    io.emit({ type: 'ordinary' });
                    step(1);
                    publish();
                    Atomics.store(new Int32Array(init.signal), 0, 1);
                    break;
                }
                case 'boundary-batch': {
                    io.emitFrameBoundary({ type: 'boundary', scene: 'middle' });
                    step(1);
                    publish();
                    io.emitFrameBoundary({ type: 'boundary', scene: 'new' });
                    for (let i = 0; i < command.count; i++) {
                        step(i);
                        publish();
                    }
                    if (init.signal) {
                        Atomics.store(new Int32Array(init.signal), 0, 2);
                    }
                    break;
                }
                case 'crash': {
                    setTimeout(() => {
                        throw new Error('Fixture crashed after startup');
                    }, 0);
                    break;
                }
            }
        },
        close() {
            if (init.failOnClose) {
                throw new Error('fixture cleanup error');
            }
        },
    };
}
