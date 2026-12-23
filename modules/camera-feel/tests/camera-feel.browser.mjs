import assert from 'node:assert/strict';

/** Trauma shake/punch/lookahead: display-only offsets, input inverse stays fixed. */
export async function exerciseCameraFeel(page) {
    const RESULT = await page.evaluate(async () => {
        const { CameraFeel: FEEL_CLASS, applyShakeToViewport: APPLY_SHAKE } = await import('/dist/camera-feel.js');
        const { CameraViewport: VIEWPORT_CLASS, OrthographicProjection: PROJECTION_CLASS } =
            await import('/dist/camera.js');
        const { JuiceActor: ACTOR_CLASS, createJuiceHitAdapter: CREATE_JUICE_ADAPTER } = await import('/dist/juice.js');
        const OUT = {};

        // 결정론 파형: 같은 시드·같은 시간 입력이면 같은 오프셋, 다른 시드는 다른 파형
        const SEQUENCE = (seed) => {
            const FEEL = new FEEL_CLASS({ seed });
            FEEL.addTrauma(0.9);
            const VALUES = [];
            const SCRATCH = {};
            for (let i = 0; i < 30; i++) {
                FEEL.update(16.7, SCRATCH);
                VALUES.push([SCRATCH.shakeX, SCRATCH.shakeY, SCRATCH.rotation]);
            }
            return VALUES;
        };
        OUT.deterministic = JSON.stringify(SEQUENCE(7)) === JSON.stringify(SEQUENCE(7));
        OUT.seedDiffers = JSON.stringify(SEQUENCE(7)) !== JSON.stringify(SEQUENCE(8));

        // trauma 캡·제곱 진폭·선형 감쇠: 상한을 넘지 않고, 프레임 분할과 무관하게 사라진다
        const FEEL = new FEEL_CLASS({ seed: 3 });
        OUT.capped = FEEL.addTrauma(5);
        let maxOffset = 0;
        const SCRATCH = {};
        for (let i = 0; i < 120; i++) {
            FEEL.update(16.7, SCRATCH);
            maxOffset = Math.max(maxOffset, Math.abs(SCRATCH.shakeX), Math.abs(SCRATCH.shakeY));
        }
        OUT.maxOffset = maxOffset;
        OUT.decayed = { trauma: FEEL.trauma, shakeX: SCRATCH.shakeX, zoomScale: SCRATCH.zoomScale };
        const SPLIT_A = new FEEL_CLASS({ seed: 3 });
        const SPLIT_B = new FEEL_CLASS({ seed: 3 });
        SPLIT_A.addTrauma(1);
        SPLIT_B.addTrauma(1);
        SPLIT_A.update(200, {});
        for (let i = 0; i < 10; i++) {
            SPLIT_B.update(20, {});
        }
        OUT.splitDecay = [SPLIT_A.trauma, SPLIT_B.trauma];

        // 줌 펀치: 표시 배율만 키웠다 1로 돌아온다
        const PUNCH = new FEEL_CLASS({ seed: 1 });
        PUNCH.punch(0.08);
        let peak = 1;
        for (let i = 0; i < 180; i++) {
            PUNCH.update(16.7, SCRATCH);
            peak = Math.max(peak, SCRATCH.zoomScale);
        }
        OUT.punch = { peak, settled: SCRATCH.zoomScale };

        // 룩어헤드/데드존: 데드존 안이면 중심 유지, 밖이면 경계까지만, 룩어헤드는 캡
        const AIM = new FEEL_CLASS({ lookaheadMs: 200, maxLookahead: 100, deadzoneX: 40, deadzoneY: 30 });
        OUT.deadzoneInside = AIM.followTargetInto(
            { cameraX: 100, cameraY: 100, targetX: 130, targetY: 85, velocityX: 0, velocityY: 0 },
            {},
        );
        OUT.lookahead = AIM.followTargetInto(
            { cameraX: 0, cameraY: 0, targetX: 100, targetY: 0, velocityX: 400, velocityY: 0 },
            {},
        );
        OUT.lookaheadCapped = AIM.followTargetInto(
            { cameraX: 0, cameraY: 0, targetX: 0, targetY: 0, velocityX: 10000, velocityY: 0 },
            {},
        );

        // 표시 전용 합성(기본): 화면은 흔들리지만 입력 역변환은 흔들리지 않는다
        const VIEWPORT = new VIEWPORT_CLASS({
            projection: new PROJECTION_CLASS({ degrees: 90 }),
            width: 800,
            height: 500,
            dpr: 2,
            x: 10,
            y: 20,
            zoom: 1,
        });
        const SHAKEN = new FEEL_CLASS({ seed: 5 });
        SHAKEN.addTrauma(1);
        SHAKEN.update(50, SCRATCH);
        const BASE = VIEWPORT.transformInto(new Array(6));
        const DISPLAY = SHAKEN.displayTransformInto(BASE, new Array(6), {
            centerX: 400,
            centerY: 250,
            pixelRatio: 2,
        });
        const INVERSE = VIEWPORT.screenToPlaneInto(400, 250, {});
        OUT.displayOnly = {
            shakeMoved: Math.abs(DISPLAY[4] - BASE[4]) + Math.abs(DISPLAY[5] - BASE[5]),
            viewportShake: [VIEWPORT.shakeX, VIEWPORT.shakeY],
            inverseCenter: [INVERSE.x, INVERSE.y],
            cameraUntouched: [VIEWPORT.camera.x, VIEWPORT.camera.y, VIEWPORT.camera.zoom],
        };
        // 대안(setShake행): 역변환까지 함께 움직이는 WYSIWYG
        APPLY_SHAKE(VIEWPORT, SCRATCH);
        const WYSIWYG = VIEWPORT.screenToPlaneInto(400, 250, {});
        OUT.wysiwyg = {
            shake: [VIEWPORT.shakeX, VIEWPORT.shakeY],
            inverseMoved: Math.hypot(WYSIWYG.x - 10, WYSIWYG.y - 20),
        };
        VIEWPORT.setShake(0, 0);

        // 끄기 스위치: 항등 출력, 꺼진 동안 쌓이지 않음, motionScale 0도 동일
        const MUTED = new FEEL_CLASS({ seed: 5 });
        MUTED.addTrauma(1);
        MUTED.punch(0.1);
        MUTED.setEnabled(false);
        MUTED.addTrauma(1);
        MUTED.punch(0.1);
        OUT.disabled = MUTED.update(16.7, {});
        MUTED.setEnabled(true);
        OUT.reenabled = MUTED.update(16.7, {});
        MUTED.setMotionScale(0);
        MUTED.addTrauma(1);
        OUT.motionZero = MUTED.update(16.7, {});

        // juice onHit 연결: 타격 한 번에 히트스톱+플래시+쉐이크+펀치
        const ACTOR = new ACTOR_CLASS();
        const HOOKED = new FEEL_CLASS({ seed: 9 });
        const ADAPTER = CREATE_JUICE_ADAPTER({
            actorFor: () => ACTOR,
            onHit: (event) => {
                HOOKED.addTrauma(event.payload.trauma);
                HOOKED.punch(0.06);
            },
        });
        ADAPTER.start({ entityId: 1, payload: { trauma: 0.6 } });
        HOOKED.update(16.7, SCRATCH);
        OUT.onHit = {
            holding: ACTOR.holding,
            trauma: HOOKED.trauma,
            shake: Math.hypot(SCRATCH.shakeX, SCRATCH.shakeY),
            zoomScale: SCRATCH.zoomScale,
        };
        // 화면 공간 mat3 합성: 항등이면 screenView와 같고, 흔들리면 중심이 shake만큼 이동한다
        const IDLE = new FEEL_CLASS({ seed: 5 });
        OUT.screenViewIdentity = [...IDLE.displayScreenViewInto(800, 500, new Float32Array(9), { pixelRatio: 2 })];
        const VIEW = SHAKEN.displayScreenViewInto(1600, 1000, new Float32Array(9), { pixelRatio: 2, feelOut: SCRATCH });
        // 중심 px(800,500)를 뷰로 보내면 클립 좌표가 shake·zoom만큼 중심에서 벗어난다
        OUT.screenViewCenter = [VIEW[0] * 800 + VIEW[3] * 500 + VIEW[6], VIEW[1] * 800 + VIEW[4] * 500 + VIEW[7]];
        OUT.screenViewShake = [SCRATCH.shakeX, SCRATCH.shakeY, SCRATCH.zoomScale];
        return OUT;
    });
    assert.equal(RESULT.deterministic, true, 'same seed and time gives same waveform');
    assert.equal(RESULT.seedDiffers, true, 'different seed decorrelates');
    assert.equal(RESULT.capped, 1, 'trauma capped at 1');
    assert.ok(RESULT.maxOffset > 3 && RESULT.maxOffset <= 18, 'shake within max offset');
    assert.deepEqual(RESULT.decayed, { trauma: 0, shakeX: 0, zoomScale: 1 }, 'trauma decays to identity');
    assert.ok(Math.abs(RESULT.splitDecay[0] - RESULT.splitDecay[1]) < 1e-9, 'decay is frame-split independent');
    assert.ok(RESULT.punch.peak > 1.03 && RESULT.punch.peak < 1.12, 'punch peaks as display scale');
    assert.ok(Math.abs(RESULT.punch.settled - 1) < 1e-9, 'punch settles to 1');
    assert.deepEqual(RESULT.deadzoneInside, { x: 100, y: 100 }, 'deadzone holds camera center');
    assert.deepEqual(RESULT.lookahead, { x: 140, y: 0 }, 'lookahead leads then deadzone pulls to edge');
    assert.deepEqual(RESULT.lookaheadCapped, { x: 60, y: 0 }, 'lookahead capped by maxLookahead');
    assert.ok(RESULT.displayOnly.shakeMoved > 0, 'display transform moves');
    assert.deepEqual(RESULT.displayOnly.viewportShake, [0, 0], 'viewport shake stays 0 in display path');
    assert.deepEqual(RESULT.displayOnly.inverseCenter, [10, 20], 'input inverse unshaken');
    assert.deepEqual(RESULT.displayOnly.cameraUntouched, [10, 20, 1], 'camera state untouched');
    assert.ok(RESULT.wysiwyg.inverseMoved > 0, 'setShake path moves inverse (WYSIWYG)');
    assert.deepEqual(
        RESULT.disabled,
        { shakeX: 0, shakeY: 0, rotation: 0, zoomScale: 1, trauma: 0 },
        'disabled is identity',
    );
    assert.equal(RESULT.reenabled.trauma, 0, 'trauma does not accumulate while disabled');
    assert.deepEqual(
        RESULT.motionZero,
        { shakeX: 0, shakeY: 0, rotation: 0, zoomScale: 1, trauma: 0 },
        'motionScale 0 is identity',
    );
    assert.equal(RESULT.onHit.holding, true, 'onHit: hitstop started');
    assert.ok(RESULT.onHit.trauma > 0.5 && RESULT.onHit.shake > 0, 'onHit: shake started');
    assert.ok(RESULT.onHit.zoomScale > 1, 'onHit: punch started');
    assert.deepEqual(
        RESULT.screenViewIdentity.map((v) => Number(v.toFixed(6))),
        [0.0025, 0, 0, 0, -0.004, 0, -1, 1, 1],
        'displayScreenViewInto identity equals screen view',
    );
    assert.ok(
        Math.abs(RESULT.screenViewCenter[0] - (RESULT.screenViewShake[0] * 2 * 2) / 1600) < 0.02 &&
            Math.abs(RESULT.screenViewCenter[1] + (RESULT.screenViewShake[1] * 2 * 2) / 1000) < 0.02,
        'displayScreenViewInto moves center by shake (rotation is small)',
    );
    return RESULT;
}
