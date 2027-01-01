import assert from 'node:assert/strict';

/** GPU analytic particles: spawn/budget/cancel/trail/adapter plus real pixels. */
export async function exerciseParticles(page) {
    const RESULT = await page.evaluate(async () => {
        const {
            ParticleSystem: SYSTEM_CLASS,
            ParticleFloor: FLOOR_CLASS,
            screenViewInto: SCREEN_VIEW,
            createParticleHitAdapter: CREATE_ADAPTER,
        } = await import('/dist/particles.js');
        const { WebGLDevice: DEVICE_CLASS } = await import('/dist/rendering.js');
        const OUT = {};
        // Two pieces of the same burst cross the height of a circular platform.
        // The first bounces despite ending outside the rim. The other misses it.
        const FLOOR = new FLOOR_CLASS({
            contains: (x, z) => x * x + z * z <= 1.05 ** 2,
            restitution: 0.5,
            friction: 0,
        });
        const CHIP = { x: 0, y: 1, z: 0, vx: 2, vy: 0, vz: 0, gravity: 8, drag: 0 };
        const MISS = { ...CHIP, z: 0.6 };
        const SLIDE = { ...CHIP, restitution: 0 };
        OUT.floor = [FLOOR.step(CHIP, 800), FLOOR.step(MISS, 800), FLOOR.step(SLIDE, 800)];
        OUT.heights = [CHIP.y, MISS.y, SLIDE.y];
        MISS.vx = -2;
        FLOOR.step(MISS, 800);
        OUT.below = MISS.y;
        // deterministic spawn randomness
        let seed = 123456789;
        const RANDOM = () => {
            seed = (seed * 1103515245 + 12345) % 2147483648;
            return seed / 2147483648;
        };
        const CANVAS = document.createElement('canvas');
        CANVAS.width = 320;
        CANVAS.height = 240;
        document.body.append(CANVAS);
        const DEVICE = new DEVICE_CLASS(CANVAS, {
            alpha: false,
            depth: false,
            stencil: false,
            antialias: false,
            preserveDrawingBuffer: true,
        });
        const SYSTEM = new SYSTEM_CLASS(DEVICE, { capacity: 40, trailCapacity: 2, random: RANDOM });
        const VIEW = SCREEN_VIEW(320, 240);
        const DRAW = () => {
            DEVICE.beginFrame({ clearColor: [0, 0, 0, 1] });
            const DRAWS = SYSTEM.draw(VIEW);
            DEVICE.endFrame();
            return DRAWS;
        };
        // spawn + real pixels: bright additive burst at center lights the middle
        SYSTEM.spawn('hitSpark', 160, 120, { count: 24, speed: [10, 30], lifeMs: [900, 1000] });
        OUT.afterSpawn = SYSTEM.stats;
        OUT.draws = DRAW();
        const GL = DEVICE.gl;
        const PIXELS = new Uint8Array(4 * 81);
        GL.readPixels(156, 116, 9, 9, GL.RGBA, GL.UNSIGNED_BYTE, PIXELS);
        OUT.centerMax = Math.max(...PIXELS);
        // time advances on GPU clock; after life passes everything is gone
        SYSTEM.update(1200);
        OUT.afterLife = SYSTEM.stats.alive;
        OUT.drawsAfterLife = DRAW();
        // budget: fill with priority 0, priority 1 evicts, priority 0 then rejected
        SYSTEM.clear();
        SYSTEM.spawn('landingDust', 10, 10, { count: 40, lifeMs: 5000, priority: 0 });
        SYSTEM.spawn('explosion', 20, 20, { count: 10, lifeMs: 5000, priority: 1 });
        OUT.budget = SYSTEM.stats;
        SYSTEM.spawn('landingDust', 30, 30, { count: 35, lifeMs: 5000, priority: 0 });
        OUT.rejected = SYSTEM.stats;
        // group cancel removes only that burst
        SYSTEM.clear();
        const KEEP = SYSTEM.spawn('hitSpark', 50, 50, { count: 5, lifeMs: 5000 });
        const DROP = SYSTEM.spawn('hitSpark', 60, 60, { count: 7, lifeMs: 5000 });
        OUT.cancelled = SYSTEM.cancelGroup(DROP);
        OUT.afterCancel = { alive: SYSTEM.stats.alive, keep: KEEP !== DROP };
        // trails: budget, push, release fades, cancel recycles
        const TRAIL = SYSTEM.createTrail('dash');
        TRAIL.push(10, 100);
        TRAIL.push(60, 100);
        TRAIL.push(120, 90);
        const SECOND = SYSTEM.createTrail('projectile');
        OUT.trailBudget = { third: SYSTEM.createTrail('dash'), rejected: SYSTEM.stats.trailRejected };
        OUT.trailDraws = DRAW();
        TRAIL.release();
        SYSTEM.update(1000);
        OUT.trailFaded = { alive: TRAIL.alive, trails: SYSTEM.stats.trails };
        SECOND.cancel();
        OUT.trailCancelled = SYSTEM.stats.trails;
        // presentation adapter: speculative burst starts, rollback stop cancels
        const ADAPTER = CREATE_ADAPTER({ system: SYSTEM, positionFor: () => ({ x: 100, y: 80 }) });
        const HANDLE = ADAPTER.start({ entityId: 3, payload: { overrides: { count: 9, lifeMs: 5000 } } });
        OUT.adapter = { alive: SYSTEM.stats.alive, reversible: ADAPTER.reversible };
        ADAPTER.stop(HANDLE);
        OUT.adapter.afterStop = SYSTEM.stats.alive;
        // preset bag budgets
        const PRESET_SYSTEM = new SYSTEM_CLASS(DEVICE, { preset: { particleLimit: 500, trailLimit: 8 } });
        OUT.presetBudget = { capacity: PRESET_SYSTEM.capacity, trailCapacity: PRESET_SYSTEM.trailCapacity };
        PRESET_SYSTEM.dispose();
        SYSTEM.dispose();
        return OUT;
    });
    assert.equal(RESULT.afterSpawn.alive, 24);
    assert.equal(RESULT.afterSpawn.capacity, 40);
    assert.deepEqual(RESULT.floor, [true, false, true]);
    assert.ok(Math.abs(RESULT.heights[0] - 0.24) < 1e-5, 'rebound uses time left after contact');
    assert.ok(RESULT.heights[1] < RESULT.heights[2] && RESULT.heights[2] < 0, 'sliding fragment falls off the rim');
    assert.ok(RESULT.below < RESULT.heights[1], 'passing under the platform does not snap back up');
    assert.ok(RESULT.draws >= 2, 'particle draws issued');
    assert.ok(RESULT.centerMax > 60, `burst lights center pixels (max ${RESULT.centerMax})`);
    assert.equal(RESULT.afterLife, 0, 'particles die by GPU clock');
    assert.equal(RESULT.budget.alive, 40);
    assert.equal(RESULT.budget.evicted, 10, 'higher priority evicts oldest');
    assert.equal(RESULT.rejected.rejected, 5, 'lower priority rejected when only protected slots remain');
    assert.equal(RESULT.rejected.evicted, 40, 'same priority slots are evicted first');
    assert.equal(RESULT.cancelled, 7);
    assert.deepEqual(RESULT.afterCancel, { alive: 5, keep: true });
    assert.equal(RESULT.trailBudget.third, null);
    assert.equal(RESULT.trailBudget.rejected, 1);
    assert.ok(RESULT.trailDraws >= 1, 'trail ribbon drawn');
    assert.deepEqual(RESULT.trailFaded, { alive: false, trails: 1 });
    assert.equal(RESULT.trailCancelled, 0);
    assert.equal(RESULT.adapter.alive, 14);
    assert.equal(RESULT.adapter.reversible, true);
    assert.equal(RESULT.adapter.afterStop, 5, 'rollback stop cancels the burst');
    assert.deepEqual(RESULT.presetBudget, { capacity: 500, trailCapacity: 8 });
    return RESULT;
}
