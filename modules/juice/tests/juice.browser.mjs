import assert from 'node:assert/strict';

/** Object-local hitstop/flash/squash: the hit object freezes, everything else keeps moving. */
export async function exerciseJuice(page) {
    const RESULT = await page.evaluate(async () => {
        const {
            JuiceActor: ACTOR_CLASS,
            Spring: SPRING_CLASS,
            ease: EASE,
            squashScaleInto: SQUASH_INTO,
            createJuiceHitAdapter: CREATE_ADAPTER,
        } = await import('/dist/juice.js');
        const { VectorContext: CONTEXT_CLASS, WebGLDevice: DEVICE_CLASS } = await import('/dist/rendering.js');
        const OUT = {};
        // easing endpoints
        OUT.easingEnds = ['linear', 'easeOutCubic', 'easeInOutCubic', 'easeOutBack', 'easeOutElastic'].map((name) => [
            EASE(name, 0),
            EASE(name, 1),
        ]);
        // underdamped spring overshoots then settles
        const SPRING = new SPRING_CLASS({ value: 0, target: 1, stiffness: 170, damping: 6 });
        let peak = 0;
        for (let i = 0; i < 600; i++) {
            peak = Math.max(peak, SPRING.update(16.7));
        }
        OUT.spring = { peak, settled: SPRING.settled, value: SPRING.value };
        const SQUASH = SQUASH_INTO(0.3, {});
        OUT.squashArea = SQUASH.scaleX * SQUASH.scaleY;
        // hitstop holds only this object's pose while the input pose keeps moving
        const ACTOR = new ACTOR_CLASS({ hitstopMs: 100, blendMs: 50, flashMs: 100 });
        const POSE = {};
        ACTOR.update(16, { x: 0, phase: 0 }, POSE);
        ACTOR.triggerHit();
        ACTOR.update(16, { x: 10, phase: 1 }, POSE);
        OUT.captured = { x: POSE.x, flash: POSE.flash, whiteFlash: ACTOR.whiteFlash };
        ACTOR.update(50, { x: 60, phase: 5 }, POSE);
        OUT.held = { x: POSE.x, phase: POSE.phase, holding: ACTOR.holding };
        ACTOR.update(40, { x: 60, phase: 5 }, POSE);
        let previous = POSE.x;
        let monotonic = true;
        for (let i = 0; i < 10; i++) {
            ACTOR.update(16, { x: 60, phase: 5 }, POSE);
            monotonic = monotonic && POSE.x >= previous - 1e-9;
            previous = POSE.x;
        }
        OUT.released = { x: POSE.x, monotonic, holding: ACTOR.holding, flash: POSE.flash };
        // retrigger extends the hold without recapturing the moving pose; cancel releases at once
        const SECOND = new ACTOR_CLASS({ hitstopMs: 50, blendMs: 0, flashMs: 0 });
        SECOND.update(16, { x: 0 }, POSE);
        SECOND.triggerHit();
        SECOND.update(16, { x: 5 }, POSE);
        SECOND.triggerHit({ hitstopMs: 200 });
        SECOND.update(100, { x: 99 }, POSE);
        OUT.retrigger = { x: POSE.x, holding: SECOND.holding };
        SECOND.cancelHit();
        SECOND.update(16, { x: 99 }, POSE);
        OUT.cancelled = { x: POSE.x, holding: SECOND.holding };
        // presentation-events adapter: speculative hit starts, rollback stop cancels
        const ACTORS = new Map([[7, new ACTOR_CLASS()]]);
        const ADAPTER = CREATE_ADAPTER({ actorFor: (id) => ACTORS.get(id) ?? null });
        const HANDLE = ADAPTER.start({ entityId: 7, payload: { hitstopMs: 80 } });
        OUT.adapter = { started: ACTORS.get(7).holding, missing: ADAPTER.start({ entityId: 9, payload: {} }) };
        ADAPTER.stop(HANDLE);
        OUT.adapter.stopped = ACTORS.get(7).holding;
        // explicit whiteFlash API on VectorContext, legacy filter path preserved
        const CANVAS = document.createElement('canvas');
        CANVAS.width = CANVAS.height = 32;
        document.body.append(CANVAS);
        const CONTEXT = new CONTEXT_CLASS(new DEVICE_CLASS(CANVAS, { alpha: false, depth: false, stencil: false }));
        CONTEXT.beginFrame();
        CONTEXT.whiteFlash = true;
        OUT.contextFlash = { whiteFlash: CONTEXT.whiteFlash, filter: CONTEXT.filter };
        CONTEXT.save();
        CONTEXT.whiteFlash = false;
        CONTEXT.restore();
        OUT.contextFlash.restored = CONTEXT.whiteFlash;
        CONTEXT.filter = 'none';
        CONTEXT.endFrame();
        OUT.contextFlash.legacyOff = CONTEXT.whiteFlash;
        // landing squash: no flash, no hold, scale dips then recovers
        const LANDER = new ACTOR_CLASS();
        LANDER.update(16, { x: 0 }, POSE);
        LANDER.triggerSquash(0.35);
        let minScaleY = 1;
        for (let i = 0; i < 30; i++) {
            LANDER.update(16, { x: 0 }, POSE);
            minScaleY = Math.min(minScaleY, POSE.scaleY);
        }
        OUT.landing = { minScaleY, holding: LANDER.holding, flash: LANDER.flash, scaleY: POSE.scaleY };
        return OUT;
    });
    for (const [START, END] of RESULT.easingEnds) {
        assert.ok(Math.abs(START) < 1e-9 && Math.abs(END - 1) < 1e-9, 'easing endpoints');
    }
    assert.ok(RESULT.spring.peak > 1.05, 'spring overshoots');
    assert.ok(RESULT.spring.settled && Math.abs(RESULT.spring.value - 1) < 1e-3, 'spring settles');
    assert.ok(Math.abs(RESULT.squashArea - 1) < 1e-9, 'squash preserves area');
    assert.equal(RESULT.captured.x, 10);
    assert.ok(RESULT.captured.flash > 0 && RESULT.captured.whiteFlash, 'flash starts');
    assert.deepEqual(RESULT.held, { x: 10, phase: 1, holding: true }, 'pose held while input moves');
    assert.ok(Math.abs(RESULT.released.x - 60) < 0.01 && RESULT.released.monotonic, 'blend lands on current pose');
    assert.equal(RESULT.released.holding, false);
    assert.equal(RESULT.released.flash, 0);
    assert.deepEqual(RESULT.retrigger, { x: 5, holding: true }, 'retrigger keeps held pose');
    assert.deepEqual(RESULT.cancelled, { x: 99, holding: false }, 'cancel releases');
    assert.equal(RESULT.adapter.started, true);
    assert.equal(RESULT.adapter.missing, null);
    assert.equal(RESULT.adapter.stopped, false);
    assert.deepEqual(RESULT.contextFlash, {
        whiteFlash: true,
        filter: 'brightness(0) invert(1)',
        restored: true,
        legacyOff: false,
    });
    assert.ok(RESULT.landing.minScaleY < 0.9, 'triggerSquash squashes on landing');
    assert.equal(RESULT.landing.holding, false, 'triggerSquash does not hold the pose');
    assert.equal(RESULT.landing.flash, 0, 'triggerSquash does not flash');
    assert.ok(Math.abs(RESULT.landing.scaleY - 1) < 0.05, 'landing squash recovers');
    return RESULT;
}
