import { installSimulationWorker } from '/dist/simulation-host.js';
import { createFixtureRuntime } from './runtime-fixture.js';

// A pre-install delay deliberately exercises worker-ready timeout without starting a runtime.
const FLAGS = new URL(self.location.href).searchParams;
if (FLAGS.has('legacy')) {
    // A cached incompatible worker must never receive start or initialize a world.
    self.onmessage = () => self.postMessage({ kind: 'prepared', version: 0 });
} else if (FLAGS.has('delayed')) {
    setTimeout(() => installSimulationWorker(createFixtureRuntime), 600);
} else {
    installSimulationWorker(createFixtureRuntime);
}
