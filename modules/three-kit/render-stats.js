import { FrameMetrics } from '../debug-tools/frame-metrics.js';

class RenderStatsRules {
    /**
     * 플레이 중 처음 보이는 순간에 일어날 GPU 일(셰이더 프로그램 컴파일·링크, geometry·인스턴스 버퍼·뼈 텍스처·재질 텍스처 업로드)을
     * 로딩 때 미리 끝냅니다(DEV-032). 숨긴 객체(visible=false)를 모두 켜고 출력의 1픽셀만 열어 한 번 실제로 그린 뒤, 그 1픽셀을 지우고
     * 상태를 되돌립니다. 숨긴 객체가 보이는 프레임은 남지 않습니다. 끝나면(오류가 나도) 숨김·`frustumCulled`·렌더러 상태를 되돌립니다.
     *
     * - `renderer.compile`은 프로그램만 만듭니다. 버퍼·텍스처는 실제로 그릴 때 올라가므로 컴파일 뒤에 한 번 그립니다(README "warmUp").
     * - 기본 출력은 화면입니다. 화면 밖에서 그리는 패스에는 같은 설정의 임시 렌더 타깃을 넘겨 그 패스의 프로그램 변종을 준비합니다.
     * - 그리기 수·삼각형 수(`renderer.info.render`)는 이 호출 전 값으로 되돌려 `RenderStats` 프레임 합계에 섞이지 않습니다.
     * - 숨긴 것은 플레이 중 보일 것이라고 가정합니다. 숨긴 조명도 켜져 조명 수가 플레이 때와 같은 변종으로 컴파일됩니다.
     *   화면 밖 객체도 올립니다(`frustumCulled`를 잠깐 끕니다). 인스턴스 수 0인 `InstanceLayer`도 버퍼 전체가 이때 올라갑니다.
     * - 선택한 출력의 왼쪽 아래 1픽셀은 지운 색이 됩니다. 임시 타깃의 소유권은 호출자에게 있습니다.
     * @param {object} renderer three.js WebGLRenderer
     * @param {object} scene three.js Scene
     * @param {object} camera 플레이에 쓰는 카메라
     * @param {{ target?: object|null }} [options] 화면 밖 패스에 사용할 three.js WebGLRenderTarget
     */
    static warmUp(renderer, scene, camera, { target = null } = {}) {
        const UNDO = [];
        const RENDER = renderer.info.render;
        const COUNTS = { calls: RENDER.calls, triangles: RENDER.triangles, points: RENDER.points, lines: RENDER.lines };
        const TARGET = renderer.getRenderTarget();
        const FACE = renderer.getActiveCubeFace();
        const LEVEL = renderer.getActiveMipmapLevel();
        // three의 Vector4를 받지 않으려고 copy()만 있는 상자를 넘깁니다(getScissor는 target.copy(scissor)만 부릅니다).
        const SCISSOR = renderer.getScissor({
            x: 0,
            y: 0,
            z: 0,
            w: 0,
            copy(box) {
                [this.x, this.y, this.z, this.w] = [box.x, box.y, box.z, box.w];
                return this;
            },
        });
        const SCISSOR_TEST = renderer.getScissorTest();
        const TARGET_SCISSOR = target?.scissor.clone();
        const TARGET_TEST = target?.scissorTest;
        const SHADOW_NEEDS_UPDATE = renderer.shadowMap.needsUpdate;
        try {
            scene.traverse((object) => {
                if (!object.visible) {
                    object.visible = true;
                    UNDO.push(() => (object.visible = false));
                }
                if (object.frustumCulled) {
                    object.frustumCulled = false;
                    UNDO.push(() => (object.frustumCulled = true));
                }
            });
            camera.updateMatrixWorld();
            if (target) {
                // setRenderTarget은 타깃 자체의 물리 픽셀 scissor를 적용합니다. 화면의 DPR을 곱하지 않습니다.
                target.scissor.set(target.viewport.x, target.viewport.y, 1, 1);
                target.scissorTest = true;
            }
            renderer.setRenderTarget(target);
            if (!target) {
                renderer.setScissor(0, 0, 1, 1);
                renderer.setScissorTest(true);
            }
            renderer.compile(scene, camera);
            renderer.render(scene, camera);
            renderer.clear();
        } finally {
            if (target) {
                target.scissor.copy(TARGET_SCISSOR);
                target.scissorTest = TARGET_TEST;
            }
            renderer.setScissor(SCISSOR.x, SCISSOR.y, SCISSOR.z, SCISSOR.w);
            renderer.setScissorTest(SCISSOR_TEST);
            renderer.setRenderTarget(TARGET, FACE, LEVEL);
            renderer.shadowMap.needsUpdate = SHADOW_NEEDS_UPDATE;
            Object.assign(RENDER, COUNTS);
            for (const RESTORE of UNDO) {
                RESTORE();
            }
        }
    }

    /**
     * 지금까지 제출한 WebGL2 명령의 완료를 메인 스레드를 막지 않고 확인합니다.
     * @param {object} renderer three.js WebGLRenderer
     * @param {{ timeoutMs?: number }} [options] 최대 대기 시간(기본 2000ms)
     * @returns {Promise<boolean>} 완료를 확인하면 true, 미지원·컨텍스트 손실·실패·시간 초과는 false
     */
    static async waitForGpu(renderer, { timeoutMs = 2000 } = {}) {
        const GL = renderer?.getContext?.();
        if (
            !GL?.fenceSync ||
            !GL.clientWaitSync ||
            !GL.deleteSync ||
            !GL.flush ||
            !Number.isFinite(timeoutMs) ||
            timeoutMs <= 0 ||
            GL.isContextLost?.()
        ) {
            return false;
        }
        const SYNC = GL.fenceSync(GL.SYNC_GPU_COMMANDS_COMPLETE, 0);
        if (!SYNC) {
            return false;
        }
        try {
            const DEADLINE = performance.now() + timeoutMs;
            GL.flush();
            // 브라우저가 펜스 상태를 갱신할 수 있도록 이벤트 루프에 제어권을 돌려줍니다.
            while (!GL.isContextLost?.()) {
                const STATUS = GL.clientWaitSync(SYNC, 0, 0);
                if (STATUS !== GL.TIMEOUT_EXPIRED) {
                    return STATUS === GL.ALREADY_SIGNALED || STATUS === GL.CONDITION_SATISFIED;
                }
                const REMAINING = DEADLINE - performance.now();
                if (REMAINING <= 0) {
                    return false;
                }
                await new Promise((resolve) => setTimeout(resolve, Math.min(8, REMAINING)));
            }
            return false;
        } finally {
            GL.deleteSync(SYNC);
        }
    }
}
const WARM_UP = RenderStatsRules.warmUp;
const WAIT_FOR_GPU = RenderStatsRules.waitForGpu;
export { WARM_UP as warmUp, WAIT_FOR_GPU as waitForGpu };
const COUNTERS = ['drawCalls', 'triangles', 'programs', 'textures'];

/**
 * three.js `WebGLRenderer`의 프레임당 렌더 제출량(드로우콜·삼각형·셰이더 프로그램·텍스처)과 프레임 간격의 최근 분포(DEV-033).
 * 후처리처럼 한 프레임에 render()를 여러 번 불러도 프레임 합계가 되도록 `renderer.info.autoReset`을 끄고 begin()에서 직접 0으로 돌립니다.
 * 기록은 debug-tools `FrameMetrics`의 고정 크기 링에 숫자 몇 개를 쓰는 것뿐이고, 요약은 snapshot()을 부를 때만 계산합니다.
 */
export class RenderStats {
    /**
     * @param {object} renderer three.js WebGLRenderer
     * @param {{ capacity?: number, stages?: string[], counters?: string[], hitch?: object, trace?: object }} [options]
     *   보관할 최근 프레임 수, 게임이 같은 프레임에 더 적을 stage·counter 이름(`metrics.stage`·`metrics.count`로 적음), 히치 기준, 표시 프레임 추적(`trace.counters`는 위 counters 중 이름)
     */
    constructor(renderer, { capacity = 240, stages = [], counters = [], hitch, trace } = {}) {
        this.info = renderer.info;
        this.info.autoReset = false;
        /** 기록을 담는 debug-tools FrameMetrics. 카운터는 drawCalls·triangles·programs·textures 뒤에 게임 counters입니다. */
        this.metrics = new FrameMetrics({ capacity, stages, counters: [...COUNTERS, ...counters], hitch, trace });
    }

    /** 프레임 시작: 제출 카운터를 0으로 되돌리고 시간 재기를 시작합니다. 앞 프레임이 end() 없이 끝났으면 먼저 닫습니다. */
    begin() {
        if (this.metrics.active) {
            this.metrics.endFrame();
        }
        this.info.reset();
        this.metrics.beginFrame(performance.now());
    }

    /** 프레임 끝: begin() 뒤에 부른 모든 render()의 제출 합계를 기록합니다. */
    end() {
        const { metrics: METRICS, info: INFO } = this;
        METRICS.count('drawCalls', INFO.render.calls);
        METRICS.count('triangles', INFO.render.triangles);
        METRICS.count('programs', INFO.programs?.length ?? 0);
        METRICS.count('textures', INFO.memory.textures);
        METRICS.endFrame();
    }

    /** 최근 프레임 요약: intervalMs(프레임 간격), cpuMs(begin~end 구간), counts(제출량), 보관한 히치. */
    snapshot() {
        return this.metrics.snapshot();
    }

    /** 진단 복사에 넣는 한 줄. */
    line() {
        const SNAPSHOT = this.snapshot();
        if (!SNAPSHOT.retainedFrames) {
            return 'render: no frames';
        }
        const ROUND = (value) => Math.round(value * 10) / 10;
        const { intervalMs: INTERVAL } = SNAPSHOT;
        const { drawCalls: DRAWS, triangles: TRIANGLES, programs: PROGRAMS, textures: TEXTURES } = SNAPSHOT.counts;
        return `render frames=${SNAPSHOT.retainedFrames} fps=${ROUND(SNAPSHOT.fps ?? 0)} intervalMs p50=${ROUND(INTERVAL.p50)} p95=${ROUND(INTERVAL.p95)} max=${ROUND(INTERVAL.max)} drawCalls mean=${Math.round(DRAWS.mean)} max=${DRAWS.max} triangles max=${TRIANGLES.max} programs=${PROGRAMS.max} textures=${TEXTURES.max}`;
    }
}
