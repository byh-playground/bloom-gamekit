class Scenarios {
    static cases(seed, count) {
        function random() {
            seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
            return seed / 4294967296;
        }
        return Array.from({ length: count }, (_, i) => ({
            point: { x: 0.33 + random() * 0.65, y: -0.14 + random() * 0.77, z: (random() - 0.5) * 0.5 },
            load: random(),
            speed: (i % 2 ? -1 : 1) * (0.17 + random() * 0.43),
            impulse: (i % 2 ? -1 : 1) * (36 + random() * 24),
            tick: 10 + (i % 10),
        }));
    }

    static trial(run, mode, { point, load, speed, impulse, tick }) {
        const BALL = ['ball', 'aim'].includes(mode);
        const PUSH = ['open', 'control', 'loop'].includes(mode);

        return run(point, load, '', {
            speed: BALL || mode === 'move' ? speed : 0,
            ball: BALL,
            power: mode === 'aim' ? 2 : 0,
            impulse: PUSH ? impulse : 0,
            tick: tick,
            proportion: mode === 'shortThigh' ? 0.44 : mode === 'longThigh' ? 0.56 : 0.5,
            control: mode !== 'open',
            feedback: mode === 'loop',
        });
    }
}
const CASES = Scenarios.cases;
const TRIAL = Scenarios.trial;
export { CASES as cases, TRIAL as trial };
