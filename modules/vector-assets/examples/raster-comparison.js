import { WebGLDevice, VectorContext, createSpriteAnimation } from '/dist/rendering.js';
import { createVectorActor, createVectorRasterAtlas, createVectorSpriteAtlas } from '/dist/vector-assets.js';
import { createVectorAssetLoader } from '/dist/vector-assets-loader.js';
import { seedScout, seedScoutSvg } from '../seed-scout-raster-comparison.compiled.js';
import { runComparison } from './raster-benchmark.js';
import { createAccumulation, ACCUMULATION_LIMIT } from './raster-accumulation.js';
class VectorAssetsRasterComparisonSession {
    #canvas;
    #stage;
    #modeInput;
    #partInput;
    #pathLabels;
    #sceneInput;
    #countInput;
    #pixelSizeInput;
    #spreadInput;
    #seedInput;
    #resolutionInput;
    #qualityInput;
    #clipInput;
    #expressionInput;
    #mixedInput;
    #sampleIntervalInput;
    #playbackRateInput;
    #timeInput;
    #zoomInput;
    #playButton;
    #status;
    #frameMetrics;
    #bakeMetrics;
    #spriteMetrics;
    #preparationMetrics;
    #pathMetrics;
    #device;
    #context;
    #meshes;
    #compiled;
    #viewBox;
    #qualityPresets;
    #qualityLoader;
    #qualityCache;
    #svgDataUrl;
    #svgSourcePath;
    #spriteClips;
    #spriteExpressions;
    #atlasBudgetBytes;
    #atlasConfigResolution;
    #timer;
    #hardware;
    #state;
    #players;
    #nextReadoutMs;
    #frameHandle;
    #benchmarkRunning;
    #accumulation;
    #accumulationController;
    start() {
        const OWNER = this;

        this.#canvas = this.#byId('canvas');
        this.#stage = this.#byId('stage');
        this.#modeInput = this.#byId('mode');
        this.#partInput = this.#byId('part-enabled');
        this.#pathLabels = { vector: '벡터', raster: '부위 텍스처', sprite: '전체 스프라이트' };
        this.#sceneInput = this.#byId('scene');
        this.#countInput = this.#byId('count');
        this.#pixelSizeInput = this.#byId('pixel-size');
        this.#spreadInput = this.#byId('spread');
        this.#seedInput = this.#byId('seed');
        this.#resolutionInput = this.#byId('resolution');
        this.#qualityInput = this.#byId('quality');
        this.#clipInput = this.#byId('clip');
        this.#expressionInput = this.#byId('expression');
        this.#mixedInput = this.#byId('mixed');
        this.#sampleIntervalInput = this.#byId('sample-interval');
        this.#playbackRateInput = this.#byId('playback-rate');
        this.#timeInput = this.#byId('time');
        this.#zoomInput = this.#byId('zoom');
        this.#playButton = this.#byId('play');
        this.#status = this.#byId('status');
        this.#frameMetrics = this.#byId('frame-metrics');
        this.#bakeMetrics = this.#byId('bake-metrics');
        this.#spriteMetrics = this.#byId('sprite-metrics');
        this.#preparationMetrics = this.#byId('preparation-metrics');
        this.#pathMetrics = this.#byId('path-metrics');
        // The part atlas and every clip/expression sprite sheet are regions of the device's one shared texture array.
        this.#device = new WebGLDevice(this.#canvas, {
            alpha: true,
            antialias: true,
            textureAtlas: { width: 2048, height: 2048, layers: 4 },
        });
        this.#context = new VectorContext(this.#device);
        this.#meshes = this.#context.acquireMeshRenderer();
        this.#compiled = seedScout;
        this.#viewBox = this.#compiled.viewBox;
        this.#qualityPresets = Object.freeze({ low: 2, standard: 4, high: 16 });
        this.#qualityLoader = createVectorAssetLoader({ maxEntries: 3 });
        this.#qualityCache = new Map([['standard', seedScout]]);
        this.#svgDataUrl = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(seedScoutSvg)}`;
        this.#svgSourcePath = 'modules/vector-assets/assets/seed-scout-raster-comparison.svg';
        this.#spriteClips = ['transform-repeat', 'bounce', 'idle'];
        this.#spriteExpressions = ['neutral', 'happy', 'surprised'];
        this.#atlasBudgetBytes = 192 * 1024 * 1024;
        this.#atlasConfigResolution = 0;
        this.#timer = this.#createGpuTimer(this.#device.gl);
        this.#hardware = this.#readHardware();
        this.#state = {
            ready: false,
            playing: true,
            autoRender: true,
            timeMs: 0,
            previousFrameMs: null,
            atlas: null,
            atlasResolution: 0,
            atlasReason: null,
            bakeCpuMs: null,
            spriteSets: new Map(),
            spriteBakeCpuMs: null,
            spriteNeedsRebuild: false,
            preparationKey: null,
            preparationGeneration: 0,
            preparation: null,
            frameOrdinal: 0,
            fpsSamples: [],
            fps: null,
            layout: null,
            benchmark: null,
            qualityKey: 'standard',
            qualityGeneration: 0,
            qualityAppliedGeneration: 0,
            qualityLoading: false,
            compileCount: 0,
            compileWallMs: null,
            loadWallMs: null,
            previousImageTexUploadCount: null,
            renderBaseline: { drawCalls: 0, vertices: 0 },
            last: null,
            error: null,
            disposed: false,
            contextLost: false,
            partEnabled: false,
        };
        this.#players = [];
        this.#nextReadoutMs = 0;
        this.#frameHandle = null;
        this.#benchmarkRunning = false;
        this.#accumulation = createAccumulation();
        this.#accumulationController = null;

        /** Regions of one resolution share the atlas; a resolution change releases every region before baking new ones. */

        this.#canvas.addEventListener('webglcontextlost', (event) => {
            event.preventDefault();
            this.#state.contextLost = true;
            this.#state.ready = false;
            this.#state.previousFrameMs = null;
            if (this.#state.preparation) {
                this.#state.preparation.status = 'stale';
            }
            this.#setStatus('그래픽 화면을 복구하고 있습니다. 재생 시간은 멈춰 있습니다.');
        });
        this.#canvas.addEventListener('webglcontextrestored', () => {
            setTimeout(() => {
                if (this.#state.disposed || this.#device.gl.isContextLost()) {
                    return;
                }
                if (this.#device.state !== 'ready' || this.#meshes.state !== 'ready') {
                    this.#state.error = '그래픽 화면을 복구하지 못했습니다.';
                    this.#state.ready = false;
                    this.#setStatus(this.#state.error, true);
                    this.#disposeComparison();
                    return;
                }
                this.#timer = this.#createGpuTimer(this.#device.gl);
                this.#hardware = this.#readHardware();
                this.#state.contextLost = false;
                this.#state.previousFrameMs = null;
                this.#state.atlasResolution = 0;
                this.#invalidatePreparation(true);
                this.#setStatus('그래픽 화면을 복구했습니다.');
                this.#scheduleNextFrame();
            }, 0);
        });

        this.#modeInput.addEventListener('change', () => {
            this.#resetTimer();
            this.#synchronizeTimeControl();
        });
        this.#byId('single-tab').addEventListener('click', () => this.#setScene('single'));
        this.#byId('crowd-tab').addEventListener('click', () => this.#setScene('crowd'));
        this.#pixelSizeInput.addEventListener('change', this.#resetTimer);
        this.#spreadInput.addEventListener('input', () => this.#setSpread(Number(this.#spreadInput.value)));
        this.#seedInput.addEventListener('change', () => this.#setSeed(Number(this.#seedInput.value)));
        this.#countInput.addEventListener('change', () => {
            this.#resetTimer();
            this.#synchronizePlayers();
        });
        this.#clipInput.addEventListener('change', () => {
            this.#resetTimer();
            this.#state.timeMs = 0;
            this.#synchronizePlayers();
            this.#synchronizeTimeControl();
        });
        this.#expressionInput.addEventListener('change', () => {
            this.#resetTimer();
            this.#synchronizePlayers();
        });
        this.#mixedInput.addEventListener('change', () => {
            this.#resetTimer();
            this.#synchronizePlayers();
        });
        this.#resolutionInput.addEventListener('change', () => {
            this.#resetTimer();
            this.#invalidatePreparation();
        });
        this.#qualityInput.addEventListener('change', () => {
            this.#setQuality(this.#qualityInput.value).catch(console.error);
        });
        this.#sampleIntervalInput.addEventListener('change', () => {
            this.#resetTimer();
            this.#invalidatePreparation();
        });
        this.#playbackRateInput.addEventListener('change', this.#resetTimer);
        this.#zoomInput.addEventListener('input', () => {
            this.#resetTimer();
            this.#synchronizeTimeControl();
        });
        this.#timeInput.addEventListener('input', () => {
            this.#resetTimer();
            this.#state.timeMs = Number(this.#timeInput.value);
            this.#state.playing = false;
            this.#synchronizeTimeControl();
        });
        this.#playButton.addEventListener('click', () => {
            this.#resetTimer();
            const CLIP = this.#compiled.metadata.clips[this.#clipInput.value];
            if (!this.#state.playing && CLIP.loop === 'once' && this.#state.timeMs >= CLIP.durationMs) {
                this.#state.timeMs = 0;
            }
            this.#state.playing = !this.#state.playing;
            this.#synchronizeTimeControl();
        });
        this.#byId('benchmark').addEventListener('click', () => {
            this.#runBenchmark({
                scene: this.#sceneInput.value,
                count: this.#sceneInput.value === 'single' ? 1 : Number(this.#countInput.value),
                pixelSize: Number(this.#pixelSizeInput.value),
                spread: Number(this.#spreadInput.value),
                seed: Number(this.#seedInput.value),
            }).catch(console.error);
        });
        this.#byId('accumulate-start').addEventListener('click', () => {
            this.#startAccumulation().catch(console.error);
        });
        this.#byId('accumulate-stop').addEventListener('click', this.#stopAccumulation);
        this.#byId('accumulate-reset').addEventListener('click', this.#resetAccumulation);
        this.#partInput.addEventListener('change', () => this.#setPartEnabled(this.#partInput.checked));
        document.querySelector('header').addEventListener('change', (event) => {
            if (
                !this.#benchmarkRunning &&
                [
                    'count',
                    'pixel-size',
                    'spread',
                    'seed',
                    'clip',
                    'expression',
                    'resolution',
                    'sample-interval',
                    'mixed',
                    'zoom',
                ].includes(event.target.id)
            ) {
                this.#state.benchmark = null;
                document.querySelector('.benchmark-results').textContent =
                    'Settings changed. Run the sequential comparison again.';
            }
        });
        window.addEventListener('pagehide', this.#disposeComparison, { once: true });

        globalThis.__rasterComparison = {
            get quality() {
                return OWNER.#qualitySnapshot();
            },
            get gpuTimerSupported() {
                return OWNER.#timer.supported;
            },
            get benchmarkState() {
                return {
                    scene: OWNER.#sceneInput.value,
                    mode: OWNER.#modeInput.value,
                    count: Number(OWNER.#countInput.value),
                    pixelSize: Number(OWNER.#pixelSizeInput.value),
                    spread: Number(OWNER.#spreadInput.value),
                    seed: Number(OWNER.#seedInput.value),
                    timeMs: OWNER.#state.timeMs,
                    playing: OWNER.#state.playing,
                    autoRender: OWNER.#state.autoRender,
                };
            },
            graphicsStatus() {
                return {
                    state: OWNER.#device.state,
                    contextLost: OWNER.#state.contextLost || OWNER.#device.gl.isContextLost(),
                    glError: OWNER.#device.gl.getError(),
                    error: OWNER.#state.error,
                };
            },
            restoreBenchmarkState(state) {
                if (OWNER.#state.disposed) {
                    return;
                }
                OWNER.#setAutoRender(false);
                OWNER.#setScene(state.scene);
                OWNER.#modeInput.value =
                    !OWNER.#partInput.checked && ['raster', 'split', 'split3'].includes(state.mode)
                        ? 'split2'
                        : state.mode;
                OWNER.#countInput.value = String(state.count);
                OWNER.#setPixelSize(state.pixelSize);
                OWNER.#setSpread(state.spread);
                OWNER.#setSeed(state.seed);
                OWNER.#synchronizePlayers();
                OWNER.#state.timeMs = state.timeMs;
                OWNER.#state.playing = state.playing;
                OWNER.#synchronizeTimeControl();
                OWNER.#setAutoRender(state.autoRender);
            },
            get ready() {
                return OWNER.#state.ready;
            },
            get error() {
                return OWNER.#state.error;
            },
            get snapshot() {
                return OWNER.#state.last;
            },
            get preparation() {
                return OWNER.#state.preparation
                    ? {
                          ...OWNER.#state.preparation,
                          entries: OWNER.#state.preparation.entries.map((entry) => ({ ...entry })),
                      }
                    : null;
            },
            dispose: this.#disposeComparison,
            setQuality: this.#setQuality,
            capturePixels() {
                if (OWNER.#state.contextLost || OWNER.#device.gl.isContextLost() || !OWNER.#state.ready) {
                    throw new Error('Graphics frame is unavailable');
                }
                const GL = OWNER.#device.gl;
                const PIXELS = new Uint8Array(OWNER.#canvas.width * OWNER.#canvas.height * 4);
                GL.readPixels(0, 0, OWNER.#canvas.width, OWNER.#canvas.height, GL.RGBA, GL.UNSIGNED_BYTE, PIXELS);
                const ERROR = GL.getError();
                if (ERROR !== GL.NO_ERROR) {
                    throw new Error(`Pixel capture failed: WebGL ${ERROR}`);
                }
                return { width: OWNER.#canvas.width, height: OWNER.#canvas.height, pixels: PIXELS };
            },
            setAutoRender: this.#setAutoRender,
            get comparisonModes() {
                return OWNER.#comparisonModes();
            },
            setPartEnabled: this.#setPartEnabled,
            pollGpuTimers() {
                return OWNER.#state.contextLost || OWNER.#device.gl.isContextLost()
                    ? OWNER.#timer.result
                    : OWNER.#timer.poll();
            },
            drainGpuSamples() {
                return OWNER.#timer.drain();
            },
            runBenchmark: this.#runBenchmark,
            startAccumulation: this.#startAccumulation,
            stopAccumulation: this.#stopAccumulation,
            resetAccumulation: this.#resetAccumulation,
            get accumulation() {
                return { running: Boolean(OWNER.#accumulationController), history: OWNER.#accumulation.snapshot() };
            },
            renderOnce({ timeMs, updateReadout = true } = {}) {
                if (OWNER.#state.qualityLoading) {
                    throw new Error('Mesh quality is still loading');
                }
                OWNER.#setAutoRender(false);
                if (timeMs !== undefined) {
                    if (!Number.isFinite(timeMs)) {
                        throw new TypeError('Finite timeMs required');
                    }
                    OWNER.#state.timeMs = timeMs;
                    OWNER.#state.playing = false;
                }
                OWNER.#render(performance.now(), true, updateReadout);
                if (OWNER.#state.contextLost) {
                    throw new Error('Graphics context is temporarily unavailable');
                }
                if (OWNER.#state.error) {
                    throw new Error(OWNER.#state.error);
                }
                return OWNER.#state.last;
            },
            setMode(value) {
                if (!OWNER.#partInput.checked && ['raster', 'split', 'split3'].includes(value)) {
                    throw new Error('Enable advanced part textures before selecting this view');
                }
                OWNER.#modeInput.value = value;
                OWNER.#modeInput.dispatchEvent(new Event('change'));
            },
            setScene: this.#setScene,
            setPixelSize: this.#setPixelSize,
            setSpread: this.#setSpread,
            setSeed: this.#setSeed,
            setCount(value) {
                OWNER.#countInput.value = String(value);
                OWNER.#countInput.dispatchEvent(new Event('change'));
            },
            setTime(value) {
                OWNER.#timeInput.value = String(value);
                OWNER.#timeInput.dispatchEvent(new Event('input'));
            },
            setClip(value) {
                OWNER.#clipInput.value = value;
                OWNER.#clipInput.dispatchEvent(new Event('change'));
            },
            setExpression(value) {
                OWNER.#expressionInput.value = value;
                OWNER.#expressionInput.dispatchEvent(new Event('change'));
            },
            setResolution(value) {
                OWNER.#resolutionInput.value = String(value);
                OWNER.#resolutionInput.dispatchEvent(new Event('change'));
            },
            setSampleInterval(value) {
                OWNER.#sampleIntervalInput.value = String(value);
                OWNER.#sampleIntervalInput.dispatchEvent(new Event('change'));
            },
            setPlaybackRate(value) {
                OWNER.#playbackRateInput.value = String(value);
                OWNER.#playbackRateInput.dispatchEvent(new Event('change'));
            },
            setMixed(value) {
                OWNER.#mixedInput.checked = Boolean(value);
                OWNER.#mixedInput.dispatchEvent(new Event('change'));
            },
            setZoom(value) {
                OWNER.#zoomInput.value = String(value);
                OWNER.#zoomInput.dispatchEvent(new Event('input'));
            },
        };
        this.#scheduleNextFrame();

        return;
    }
    #byId(id) {
        return document.getElementById(id);
    }
    #comparisonModes() {
        return this.#partInput.checked ? ['vector', 'raster', 'sprite'] : ['vector', 'sprite'];
    }
    #setPartEnabled = (value) => {
        if (this.#state.partEnabled === Boolean(value)) {
            return;
        }
        this.#stopAccumulation();
        this.#partInput.checked = Boolean(value);
        this.#state.partEnabled = this.#partInput.checked;
        document.body.dataset.parts = String(this.#partInput.checked);
        for (const OPTION of this.#modeInput.options) {
            if (['raster', 'split', 'split3'].includes(OPTION.value)) {
                OPTION.hidden = !this.#partInput.checked;
                OPTION.disabled = !this.#partInput.checked;
            }
        }
        if (this.#partInput.checked && this.#modeInput.value === 'split2') {
            this.#modeInput.value = 'split3';
        }
        if (!this.#partInput.checked && ['raster', 'split', 'split3'].includes(this.#modeInput.value)) {
            this.#modeInput.value = 'split2';
        }
        this.#state.benchmark = null;
        document.querySelector('.benchmark-results').textContent = 'Enabled paths changed. Run the comparison again.';
        if (this.#partInput.checked) {
            // Baking requires an active render frame, never an input event.
            this.#state.atlasResolution = 0;
        } else {
            this.#ensureAtlas();
        }
        this.#invalidatePreparation(true);
        this.#resetTimer();
        this.#synchronizeTimeControl();
    };
    #benchmarkConfigKey(config = {}) {
        return JSON.stringify({
            scene: config.scene ?? this.#sceneInput.value,
            paths: this.#comparisonModes(),
            count: config.count ?? (this.#sceneInput.value === 'single' ? 1 : Number(this.#countInput.value)),
            pixelSize: config.pixelSize ?? Number(this.#pixelSizeInput.value),
            spread: config.spread ?? Number(this.#spreadInput.value),
            seed: config.seed ?? Number(this.#seedInput.value),
            clip: this.#clipInput.value,
            expression: this.#expressionInput.value,
            resolution: Number(this.#resolutionInput.value),
            interval: Number(this.#sampleIntervalInput.value),
            playbackRate: Number(this.#playbackRateInput.value),
            mixed: this.#mixedInput.checked,
            zoom: Number(this.#zoomInput.value),
            quality: this.#state.qualityKey,
            curveSegments: this.#compiled.compilerOptions.curveSegments,
            strokeArcDivisions: this.#compiled.compilerOptions.strokeArcDivisions,
            canvasWidth: this.#canvas.width,
            canvasHeight: this.#canvas.height,
            dpr: devicePixelRatio || 1,
            restores: this.#device.stats.restores,
        });
    }
    #showAccumulation() {
        const RESULTS = this.#byId('accumulated-results');
        RESULTS.replaceChildren();
        for (const CONDITION of this.#accumulation.snapshot().reverse()) {
            const TITLE = document.createElement('p');
            TITLE.textContent = `${CONDITION.label} · ${CONDITION.rounds} balanced rounds · setup wall ${this.#benchmarkValue(CONDITION.setupWallMs)} · initial atlas CPU ${this.#benchmarkValue(CONDITION.initialPreparationCpuMs)} · logical atlas ${CONDITION.atlasAllocatedBytes.toLocaleString()} B · steady image upload / bake Δ0`;
            const TABLE = document.createElement('table');
            const HEAD = TABLE.createTHead().insertRow();
            for (const LABEL of [
                'Path / metric (ms)',
                'n / expected',
                'Mean',
                'p50',
                'p95',
                'p99',
                'Max',
                '>16.7 ms',
                'Sampled time / RAF FPS',
            ]) {
                const CELL = document.createElement('th');
                CELL.textContent = LABEL;
                HEAD.append(CELL);
            }
            const BODY = TABLE.createTBody();
            for (const METHOD of CONDITION.methods) {
                for (const [LABEL, STATS] of [
                    ['CPU total', METHOD.cpuTotalMs],
                    ['CPU submit', METHOD.submitMs],
                    ['GPU', METHOD.gpuMs],
                    ['RAF interval', METHOD.frameIntervalMs],
                ]) {
                    const ROW = BODY.insertRow();
                    const GPU = LABEL === 'GPU';
                    const COUNT = GPU
                        ? `${STATS.count}/${STATS.expectedCount} (${(STATS.coverage * 100).toFixed(0)}%)`
                        : String(STATS.count);
                    for (const VALUE of [
                        `${this.#pathLabels[METHOD.mode]} · ${LABEL}`,
                        COUNT,
                        ...['mean', 'p50', 'p95', 'p99', 'max'].map((field) => this.#benchmarkValue(STATS[field], '')),
                        STATS.count ? String(STATS.overBudgetCount) : 'not measured',
                        `${(METHOD.measuredDurationMs / 1000).toFixed(2)} s / ${this.#benchmarkValue(METHOD.fps, ' FPS')}`,
                    ]) {
                        ROW.insertCell().textContent = VALUE;
                    }
                }
                const NOTE = BODY.insertRow().insertCell();
                NOTE.colSpan = 9;
                NOTE.textContent = `${METHOD.mode}: GPU ${METHOD.gpuMs.status} (${METHOD.gpuMs.observedStatuses}); disjoint rounds discarded ${METHOD.gpuMs.invalidRounds}. GPU statistics cover only valid returned samples. Draw calls p50 ${METHOD.drawCalls.p50}.`;
            }
            RESULTS.append(TITLE, TABLE);
        }
        if (!RESULTS.childNodes.length) {
            RESULTS.textContent = 'No accumulated samples. Start to collect balanced full-viewport rounds.';
        }
    }
    #stopAccumulation = () => {
        this.#accumulationController?.abort();
    };
    #resetAccumulation = () => {
        if (this.#accumulationController) {
            throw new Error('Stop measurement before resetting');
        }
        this.#accumulation.reset();
        this.#state.benchmark = null;
        document.querySelector('.benchmark-results').textContent = 'Measurements cleared.';
        this.#showAccumulation();
        this.#byId('accumulation-status').textContent = 'Cleared. No accumulated samples.';
    };
    #startAccumulation = async ({ maxRounds = 100 } = {}) => {
        if (this.#benchmarkRunning || this.#state.qualityLoading || !this.#state.ready) {
            throw new Error('Wait for preparation or the current comparison to finish');
        }
        if (this.#clipInput.value !== 'transform-repeat' || this.#mixedInput.checked) {
            this.#byId('accumulation-status').textContent = 'Select transform-repeat and turn off mixed motion.';
            return this.#accumulation.snapshot();
        }
        const KEY = this.#benchmarkConfigKey();
        const CONFIG = JSON.parse(KEY);
        const LABEL = `${CONFIG.paths.join(' / ')} · ${CONFIG.scene} N=${CONFIG.count} · ${CONFIG.quality} curve=${CONFIG.curveSegments}/arc=${CONFIG.strokeArcDivisions} · image=${CONFIG.resolution}px step=${CONFIG.interval}ms · ${CONFIG.clip}/${CONFIG.expression} · size=${CONFIG.pixelSize}px spread=${CONFIG.spread}% seed=${CONFIG.seed} zoom=${CONFIG.zoom} · ${CONFIG.canvasWidth}×${CONFIG.canvasHeight} DPR=${CONFIG.dpr} · speed=${CONFIG.playbackRate} · restore=${CONFIG.restores}`;
        const CONTROLLER = new AbortController();
        this.#accumulationController = CONTROLLER;
        this.#benchmarkRunning = true;
        const CONTROLS = [
            ...document.querySelectorAll(
                'header input, header select, header button, #benchmark, #accumulate-start, #accumulate-reset',
            ),
        ];
        const DISABLED = CONTROLS.map((control) => control.disabled);
        CONTROLS.forEach((control) => {
            control.disabled = true;
        });
        this.#byId('accumulate-stop').disabled = false;
        const STATUS_TEXT = this.#byId('accumulation-status');
        const INTERRUPT = () => CONTROLLER.abort();
        const HIDDEN = () => {
            if (document.hidden) {
                INTERRUPT();
            }
        };
        window.addEventListener('resize', INTERRUPT);
        document.addEventListener('visibilitychange', HIDDEN);
        this.#canvas.addEventListener('webglcontextlost', INTERRUPT);
        try {
            for (let round = 0; round < maxRounds; round++) {
                const PREVIOUS = this.#accumulation.snapshot().find((entry) => entry.key === KEY);
                if ((PREVIOUS?.methods[0].measuredFrames ?? 0) >= ACCUMULATION_LIMIT) {
                    STATUS_TEXT.textContent =
                        '6,000 exact samples per path reached. Reset or choose another condition.';
                    break;
                }
                const ORDER = this.#comparisonModes();
                if ((PREVIOUS?.rounds ?? 0) % 2) {
                    ORDER.reverse();
                }
                const RESULT = await runComparison(globalThis.__rasterComparison, {
                    orders: [ORDER],
                    signal: CONTROLLER.signal,
                    shouldCancel: () => this.#benchmarkConfigKey() !== KEY,
                    onProgress: ({ mode, phase }) => {
                        STATUS_TEXT.textContent = `${mode}: ${phase} · ${PREVIOUS?.rounds ?? 0} completed rounds. Stop discards only the incomplete round.`;
                    },
                });
                if (CONTROLLER.signal.aborted || this.#benchmarkConfigKey() !== KEY) {
                    throw new DOMException('Conditions changed', 'AbortError');
                }
                const HISTORY = this.#accumulation.append(KEY, LABEL, RESULT);
                this.#state.benchmark = { key: KEY, methods: HISTORY.find((entry) => entry.key === KEY).methods };
                this.#showAccumulation();
                STATUS_TEXT.textContent = 'Round saved. Initial preparation and 30 warmup frames per path excluded.';
            }
        } catch (error) {
            STATUS_TEXT.textContent =
                error.name === 'AbortError'
                    ? 'Stopped. Completed balanced rounds retained; incomplete round discarded. Resume with unchanged settings to append.'
                    : `Measurement failed: ${error.message}. Completed rounds retained.`;
            if (error.name !== 'AbortError') {
                throw error;
            }
        } finally {
            window.removeEventListener('resize', INTERRUPT);
            document.removeEventListener('visibilitychange', HIDDEN);
            this.#canvas.removeEventListener('webglcontextlost', INTERRUPT);
            CONTROLS.forEach((control, index) => {
                control.disabled = DISABLED[index];
            });
            this.#byId('accumulate-stop').disabled = true;
            this.#accumulationController = null;
            this.#benchmarkRunning = false;
        }
        return this.#accumulation.snapshot();
    };
    #benchmarkValue(value, suffix = ' ms') {
        return value === null || value === undefined ? 'unavailable' : `${value.toFixed(2)}${suffix}`;
    }
    #showBenchmarkResult(result) {
        const RESULTS = document.querySelector('.benchmark-results');
        RESULTS.replaceChildren();
        const TABLE = document.createElement('table');
        const HEAD = document.createElement('thead');
        const HEADER_ROW = document.createElement('tr');
        for (const LABEL of [
            'Path',
            'FPS',
            'Frame interval p50 / p95',
            'CPU total p50 / p95',
            'CPU submit p50 / p95',
            'GPU p50 / p95',
        ]) {
            const CELL = document.createElement('th');
            CELL.textContent = LABEL;
            HEADER_ROW.append(CELL);
        }
        HEAD.append(HEADER_ROW);
        TABLE.append(HEAD);
        const BODY = document.createElement('tbody');
        for (const METHOD of result.methods) {
            const ROW = document.createElement('tr');
            const COVERAGE = `${METHOD.gpuMs.count}/${METHOD.gpuMs.expectedCount ?? METHOD.measuredFrames}`;
            const GPU =
                METHOD.gpuMs.status === 'available'
                    ? `${this.#benchmarkValue(METHOD.gpuMs.p50)} / ${this.#benchmarkValue(METHOD.gpuMs.p95)} (${COVERAGE})`
                    : `${METHOD.gpuMs.status} (${COVERAGE})`;
            for (const VALUE of [
                this.#pathLabels[METHOD.mode],
                this.#benchmarkValue(METHOD.fps, ' FPS'),
                `${this.#benchmarkValue(METHOD.frameIntervalMs.p50)} / ${this.#benchmarkValue(METHOD.frameIntervalMs.p95)}`,
                `${this.#benchmarkValue(METHOD.cpuTotalMs.p50)} / ${this.#benchmarkValue(METHOD.cpuTotalMs.p95)}`,
                `${this.#benchmarkValue(METHOD.submitMs.p50)} / ${this.#benchmarkValue(METHOD.submitMs.p95)}`,
                GPU,
            ]) {
                const CELL = document.createElement('td');
                CELL.textContent = VALUE;
                ROW.append(CELL);
            }
            BODY.append(ROW);
        }
        TABLE.append(BODY);
        const CAPTION = document.createElement('p');
        const PLACEMENT =
            result.config.scene === 'single'
                ? `zoom ${Number(this.#zoomInput.value).toFixed(1)}×`
                : `${result.config.pixelSize} CSS px · spread ${result.config.spread}% · seed ${result.config.seed}`;
        CAPTION.textContent = `Sequential full-viewport comparison · ${result.config.scene} · ${result.config.count} characters · ${PLACEMENT} · ${this.#clipInput.value}/${this.#expressionInput.value}`;
        RESULTS.append(CAPTION, TABLE);
    }
    #runBenchmark = async (options = {}) => {
        if (this.#benchmarkRunning) {
            throw new Error('Comparison already running');
        }
        if (this.#clipInput.value !== 'transform-repeat' || this.#mixedInput.checked) {
            document.querySelector('.benchmark-results').textContent =
                'Select transform-repeat and turn off mixed motion for the repeatable sequential comparison.';
            throw new Error('Sequential comparison requires transform-repeat and mixed motion off.');
        }
        this.#benchmarkRunning = true;
        const BUTTON = this.#byId('benchmark');
        const RESULTS = document.querySelector('.benchmark-results');
        const CONTROLS = [
            ...document.querySelectorAll(
                'header input, header select, header button, #benchmark, #accumulate-start, #accumulate-reset',
            ),
        ];
        const DISABLED = CONTROLS.map((control) => control.disabled);
        for (const CONTROL of CONTROLS) {
            CONTROL.disabled = true;
        }
        BUTTON.disabled = true;
        RESULTS.textContent =
            'Measuring sequential full-viewport paths. Atlas preparation is separate from measured frames.';
        try {
            const RESULT = await runComparison(globalThis.__rasterComparison, options);
            this.#state.benchmark = { key: this.#benchmarkConfigKey(RESULT.config), methods: RESULT.methods };
            this.#showBenchmarkResult(RESULT);
            return RESULT;
        } catch (error) {
            RESULTS.textContent = `Comparison failed: ${error.message}`;
            throw error;
        } finally {
            CONTROLS.forEach((control, index) => {
                control.disabled = DISABLED[index];
            });
            this.#benchmarkRunning = false;
        }
    };
    #readHardware() {
        const GL = this.#device.gl;
        const DEBUG = GL.getExtension('WEBGL_debug_renderer_info');
        return {
            backend: this.#device.stats.backend ?? 'WebGL 2',
            renderer: GL.getParameter(DEBUG?.UNMASKED_RENDERER_WEBGL ?? GL.RENDERER),
            vendor: GL.getParameter(DEBUG?.UNMASKED_VENDOR_WEBGL ?? GL.VENDOR),
        };
    }
    #resetTimer = () => {
        if (!this.#state.contextLost && !this.#device.gl.isContextLost()) {
            this.#timer.clearDisplay();
        }
    };
    #scheduleNextFrame() {
        if (this.#state.autoRender && !this.#state.disposed && this.#frameHandle === null) {
            this.#frameHandle = requestAnimationFrame(this.#render);
        }
    }
    #setAutoRender = (enabled) => {
        this.#state.autoRender = Boolean(enabled);
        this.#state.previousFrameMs = null;
        if (!this.#state.autoRender && this.#frameHandle !== null) {
            cancelAnimationFrame(this.#frameHandle);
            this.#frameHandle = null;
        }
        this.#scheduleNextFrame();
    };
    #createGpuTimer(gl) {
        const EXTENSION = gl.getExtension('EXT_disjoint_timer_query_webgl2');
        const PENDING = [];
        const COMPLETED = [];
        let lastMs = null;
        let lastLabel = null;
        let condition = EXTENSION ? '대기 중' : '지원하지 않음';
        let discardedCount = 0;
        let activeEntry = null;
        let evictedCount = 0;
        const DISCARD_DISJOINT = () => {
            discardedCount += PENDING.length + COMPLETED.length;
            COMPLETED.length = 0;
            for (const ENTRY of PENDING.splice(0)) {
                gl.deleteQuery(ENTRY.query);
            }
            lastMs = null;
            lastLabel = null;
            condition = '측정 무효 · GPU disjoint';
        };
        return {
            get supported() {
                return Boolean(EXTENSION);
            },
            begin(label) {
                if (!EXTENSION || activeEntry || PENDING.length >= 6) {
                    return null;
                }
                if (gl.getParameter(EXTENSION.GPU_DISJOINT_EXT)) {
                    DISCARD_DISJOINT();
                    return null;
                }
                const QUERY = gl.createQuery();
                if (!QUERY) {
                    return null;
                }
                gl.beginQuery(EXTENSION.TIME_ELAPSED_EXT, QUERY);
                activeEntry = { query: QUERY, label };
                return activeEntry;
            },
            end(entry) {
                if (!entry) {
                    return;
                }
                gl.endQuery(EXTENSION.TIME_ELAPSED_EXT);
                activeEntry = null;
                PENDING.push(entry);
            },
            poll() {
                if (!EXTENSION) {
                    return this.result;
                }
                if (gl.getParameter(EXTENSION.GPU_DISJOINT_EXT)) {
                    DISCARD_DISJOINT();
                    return this.result;
                }
                while (PENDING.length && gl.getQueryParameter(PENDING[0].query, gl.QUERY_RESULT_AVAILABLE)) {
                    const ENTRY = PENDING.shift();
                    const GPU_MS = gl.getQueryParameter(ENTRY.query, gl.QUERY_RESULT) / 1e6;
                    gl.deleteQuery(ENTRY.query);
                    if (gl.getParameter(EXTENSION.GPU_DISJOINT_EXT)) {
                        discardedCount++;
                        DISCARD_DISJOINT();
                        return this.result;
                    }
                    lastMs = GPU_MS;
                    lastLabel = ENTRY.label;
                    COMPLETED.push({ ...ENTRY.label, gpuMs: GPU_MS });
                    if (COMPLETED.length > 4096) {
                        COMPLETED.shift();
                        evictedCount++;
                    }
                    condition = '비동기 측정';
                }
                return this.result;
            },
            get result() {
                return {
                    ms: lastMs,
                    label: lastLabel,
                    condition,
                    pendingCount: PENDING.length,
                    discardedCount,
                    evictedCount,
                };
            },
            drain() {
                return COMPLETED.splice(0);
            },
            clearDisplay() {
                lastMs = null;
                lastLabel = null;
                condition = EXTENSION ? '대기 중' : '지원하지 않음';
            },
            reset() {
                if (activeEntry) {
                    if (!gl.isContextLost()) {
                        gl.endQuery(EXTENSION.TIME_ELAPSED_EXT);
                    }
                    gl.deleteQuery(activeEntry.query);
                    activeEntry = null;
                }
                for (const ENTRY of PENDING.splice(0)) {
                    gl.deleteQuery(ENTRY.query);
                }
                COMPLETED.length = 0;
                lastMs = null;
                lastLabel = null;
                condition = EXTENSION ? '대기 중' : '지원하지 않음';
            },
            dispose() {
                this.reset();
            },
        };
    }
    #setStatus(message, error = false) {
        this.#status.textContent = message;
        this.#status.classList.toggle('error', error);
    }
    #invalidatePreparation(force = false) {
        const CONFIG_KEY = JSON.stringify([
            this.#compiled.sourceSha256,
            this.#state.qualityKey,
            this.#partInput.checked,
            Number(this.#resolutionInput.value),
            Number(this.#sampleIntervalInput.value),
            this.#device.stats.restores ?? 0,
        ]);
        if (!force && !this.#state.spriteNeedsRebuild && this.#state.preparationKey === CONFIG_KEY) {
            return;
        }
        this.#state.preparationKey = null;
        this.#state.spriteNeedsRebuild = true;
        this.#state.ready = false;
        this.#state.previousFrameMs = null;
        if (this.#state.preparation) {
            this.#state.preparation.status = 'stale';
        }
        this.#preparationMetrics.textContent = 'Atlas preparation pending configuration change';
        this.#scheduleNextFrame();
    }
    #phaseFor(index, clip) {
        if (index === 0) {
            return 0;
        }
        return Math.floor((((index * 73) % 997) / 997) * this.#compiled.metadata.clips[clip].durationMs);
    }
    #clipFor(index) {
        const CHOSEN = this.#clipInput.value;
        return this.#mixedInput.checked && index % 2 ? (CHOSEN === 'idle' ? 'bounce' : 'idle') : CHOSEN;
    }
    #synchronizePlayers() {
        const COUNT = this.#sceneInput.value === 'single' ? 1 : Number(this.#countInput.value);
        while (this.#players.length > COUNT) {
            this.#players.pop().dispose();
        }
        while (this.#players.length < COUNT) {
            const INDEX = this.#players.length;
            const CLIP = this.#clipFor(INDEX);
            const PLAYER = createVectorActor(this.#context, this.#compiled, {
                clip: CLIP,
                startedAtMs: -this.#phaseFor(INDEX, CLIP),
            });
            PLAYER.setExpression(this.#expressionInput.value);
            this.#players.push(PLAYER);
        }
        for (let index = 0; index < this.#players.length; index++) {
            const PLAYER = this.#players[index];
            const CLIP = this.#clipFor(index);
            if (PLAYER.currentClip !== CLIP) {
                PLAYER.play(CLIP, -this.#phaseFor(index, CLIP));
            }
            if (PLAYER.currentExpression !== this.#expressionInput.value) {
                PLAYER.setExpression(this.#expressionInput.value);
            }
        }
    }
    #unitHash(index, seed, axis) {
        let value = (Math.imul(index + 1, 0x9e3779b1) ^ Math.imul(seed, 0x85ebca6b) ^ axis) >>> 0;
        value ^= value >>> 16;
        value = Math.imul(value, 0x7feb352d);
        value ^= value >>> 15;
        value = Math.imul(value, 0x846ca68b);
        value ^= value >>> 16;
        return (value >>> 0) / 4294967296;
    }
    #layoutPoints(count) {
        if (this.#sceneInput.value === 'single') {
            return [[0.5, 0.5]];
        }
        const SEED = Number(this.#seedInput.value);
        const SPREAD = Number(this.#spreadInput.value) / 100;
        const POINTS = new Array(count);
        for (let index = 0; index < count; index++) {
            POINTS[index] = [
                0.5 + (this.#unitHash(index, SEED, 0x243f6a88) - 0.5) * SPREAD,
                0.5 + (this.#unitHash(index, SEED, 0x13198a2e) - 0.5) * SPREAD,
            ];
        }
        return POINTS;
    }
    #cameraLayout(side, width, height, points) {
        const THREE_WAY = this.#modeInput.value === 'split3';
        const SPLIT = this.#modeInput.value === 'split' || this.#modeInput.value === 'split2';
        const PANEL_WIDTH = THREE_WAY ? width / 3 : SPLIT ? width / 2 : width;
        const PANEL_X = THREE_WAY
            ? side === 'vector'
                ? 0
                : side === 'raster'
                  ? width / 3
                  : (width * 2) / 3
            : SPLIT && side !== 'vector'
              ? width / 2
              : 0;
        const COUNT = this.#players.length;
        const SINGLE = this.#sceneInput.value === 'single';
        const SIZE = SINGLE
            ? Math.max(1, Math.min(PANEL_WIDTH, height) * 0.68 * Number(this.#zoomInput.value))
            : Number(this.#pixelSizeInput.value);
        const MARGIN_X = Math.min(PANEL_WIDTH / 2, SIZE * 0.75);
        const MARGIN_Y = Math.min(height / 2, SIZE * 0.75);
        const SCALE = SIZE / Math.max(this.#viewBox[2], this.#viewBox[3]);
        const POSITIONS = new Array(COUNT);
        for (let i = 0; i < COUNT; i++) {
            const CENTER_X = PANEL_X + MARGIN_X + (SINGLE ? 0.5 : points[i][0]) * (PANEL_WIDTH - 2 * MARGIN_X);
            const CENTER_Y = MARGIN_Y + (SINGLE ? 0.5 : points[i][1]) * (height - 2 * MARGIN_Y);
            POSITIONS[i] = [
                SCALE,
                0,
                0,
                SCALE,
                CENTER_X - (this.#viewBox[0] + this.#viewBox[2] / 2) * SCALE,
                CENTER_Y - (this.#viewBox[1] + this.#viewBox[3] / 2) * SCALE,
            ];
        }
        return POSITIONS;
    }
    #synchronizeTimeControl() {
        const CLIP = this.#compiled.metadata.clips[this.#clipInput.value];
        const DURATION = CLIP.durationMs * (CLIP.loop === 'alternate' ? 2 : 1);
        const DISPLAY_TIME =
            CLIP.loop === 'once' ? Math.min(DURATION, this.#state.timeMs) : this.#state.timeMs % DURATION;
        this.#timeInput.max = String(DURATION);
        this.#timeInput.value = String(Math.max(0, Math.round(DISPLAY_TIME)));
        this.#byId('time-value').value = `${Math.round(DISPLAY_TIME)} / ${DURATION} ms`;
        this.#byId('zoom-value').value = `${Number(this.#zoomInput.value).toFixed(1)}×`;
        this.#playButton.textContent = this.#state.playing ? '일시정지' : '재생';
        this.#playButton.setAttribute('aria-pressed', String(this.#state.playing));
        this.#byId('spread-value').value = `${this.#spreadInput.value}%`;
        this.#stage.dataset.mode = this.#modeInput.value;
    }
    #setScene = (value) => {
        if (value !== 'single' && value !== 'crowd') {
            throw new RangeError('Scene must be single or crowd');
        }
        this.#sceneInput.value = value;
        document.body.dataset.scene = value;
        this.#byId('single-tab').setAttribute('aria-selected', String(value === 'single'));
        this.#byId('crowd-tab').setAttribute('aria-selected', String(value === 'crowd'));
        if (!this.#benchmarkRunning) {
            this.#state.benchmark = null;
            document.querySelector('.benchmark-results').textContent =
                'Scene changed. Run the sequential comparison again.';
        }
        this.#resetTimer();
        this.#synchronizePlayers();
    };
    #setPixelSize = (value) => {
        if (!Number.isFinite(value) || value < 1 || value > 512) {
            throw new RangeError('Character CSS pixel size must be between 1 and 512');
        }
        this.#pixelSizeInput.value = String(value);
        this.#resetTimer();
    };
    #setSpread = (value) => {
        if (!Number.isFinite(value) || value < 25 || value > 100) {
            throw new RangeError('Spread must be between 25 and 100');
        }
        this.#spreadInput.value = String(value);
        this.#synchronizeTimeControl();
        this.#resetTimer();
    };
    #setSeed = (value) => {
        if (!Number.isSafeInteger(value)) {
            throw new TypeError('Seed must be a safe integer');
        }
        this.#seedInput.value = String(value);
        this.#resetTimer();
    };
    #setQuality = async (value) => {
        if (!Object.hasOwn(this.#qualityPresets, value)) {
            throw new RangeError('Quality must be low, standard, or high');
        }
        this.#qualityInput.value = value;
        const GENERATION = ++this.#state.qualityGeneration;
        if (value === this.#state.qualityKey) {
            this.#state.qualityLoading = false;
            this.#scheduleNextFrame();
            return this.#state.qualityKey;
        }
        this.#state.qualityLoading = true;
        this.#state.ready = false;
        this.#state.previousFrameMs = null;
        this.#setStatus(`Loading ${value} SVG mesh quality…`);
        const STARTED = performance.now();
        let descriptor;
        let compiledNow = false;
        try {
            descriptor = this.#qualityCache.get(value);
            if (!descriptor) {
                descriptor = await this.#qualityLoader.load(this.#svgDataUrl, {
                    sourcePath: this.#svgSourcePath,
                    expectedSha256: seedScout.sourceSha256,
                    curveSegments: this.#qualityPresets[value],
                    strokeArcDivisions: 2,
                });
                compiledNow = true;
                if (!this.#state.disposed && !this.#qualityCache.has(value)) {
                    this.#qualityCache.set(value, descriptor);
                    this.#state.compileCount++;
                }
            }
            const LOAD_WALL_MS = compiledNow ? performance.now() - STARTED : null;
            if (this.#state.disposed || GENERATION !== this.#state.qualityGeneration) {
                return null;
            }
            if (this.#state.contextLost || this.#device.state !== 'ready' || this.#device.gl.isContextLost()) {
                throw new Error('Graphics context is unavailable during mesh quality switch');
            }
            // Created before anything is torn down, so a descriptor the runtime rejects leaves the current view intact.
            const PROBE = createVectorActor(this.#context, descriptor);
            this.#clearSpriteSets();
            this.#state.atlas?.dispose();
            this.#state.atlas = null;
            this.#state.atlasResolution = 0;
            for (const PLAYER of this.#players.splice(0)) {
                PLAYER.dispose();
            }
            this.#compiled = descriptor;
            this.#viewBox = this.#compiled.viewBox;
            PROBE.dispose();
            this.#state.qualityKey = value;
            this.#state.benchmark = null;
            this.#state.qualityAppliedGeneration++;
            this.#state.compileWallMs = null;
            this.#state.loadWallMs = LOAD_WALL_MS;
            this.#state.qualityLoading = false;
            this.#state.previousFrameMs = null;
            this.#invalidatePreparation(true);
            this.#setStatus(`${value} mesh quality ready; preparing atlases…`);
            this.#scheduleNextFrame();
            return value;
        } catch (error) {
            if (!this.#state.disposed && GENERATION === this.#state.qualityGeneration) {
                this.#qualityInput.value = this.#state.qualityKey;
                this.#state.qualityLoading = false;
                this.#state.previousFrameMs = null;
                this.#setStatus(`Mesh quality load failed: ${error.message}`, true);
                this.#scheduleNextFrame();
            }
            throw error;
        }
    };
    #ensureResolution(resolution) {
        if (this.#atlasConfigResolution === resolution) {
            return;
        }
        this.#clearSpriteSets();
        this.#state.atlas?.dispose();
        this.#state.atlas = null;
        this.#state.atlasResolution = 0;
        this.#state.spriteNeedsRebuild = true;
        this.#atlasConfigResolution = resolution;
    }
    #ensureAtlas() {
        if (!this.#partInput.checked) {
            this.#state.atlas?.dispose();
            this.#state.atlas = null;
            this.#state.atlasResolution = 0;
            this.#state.atlasReason = 'advancedDisabled';
            this.#state.bakeCpuMs = null;
            return;
        }
        const RESOLUTION = Number(this.#resolutionInput.value);
        if (this.#state.atlasResolution === RESOLUTION && this.#atlasConfigResolution === RESOLUTION) {
            return;
        }
        this.#ensureResolution(RESOLUTION);
        this.#state.atlas?.dispose();
        this.#state.atlas = null;
        this.#state.atlasReason = null;
        this.#state.atlasResolution = RESOLUTION;
        const STARTED = performance.now();
        let candidate = null;
        try {
            candidate = createVectorRasterAtlas(this.#context, this.#compiled, {
                pixelsPerUnit: RESOLUTION / Math.max(this.#viewBox[2], this.#viewBox[3]),
                padding: 2,
            });
            const RESULT = candidate.bake();
            if (RESULT.backend === 'raster') {
                this.#state.atlas = candidate;
            } else {
                this.#state.atlasReason = RESULT.reason ?? candidate.stats.reason ?? 'atlasUnavailable';
                candidate.dispose();
            }
            this.#state.bakeCpuMs = performance.now() - STARTED;
            this.#setStatus(`같은 SVG ${this.#compiled.sourceSha256.slice(0, 12)} · 래스터 부위 그림 ${RESOLUTION}px`);
        } catch (error) {
            candidate?.dispose();
            this.#state.atlasReason = error.message;
            this.#state.bakeCpuMs = performance.now() - STARTED;
            this.#setStatus(`래스터 굽기에 실패해 벡터로 표시합니다: ${error.message}`, true);
        }
    }
    #releaseSpriteSet(entry) {
        for (const PLAYER of entry.players.values()) {
            PLAYER.dispose();
        }
        entry.resource?.dispose();
        entry.baker?.dispose();
    }
    #clearSpriteSets() {
        for (const ENTRY of this.#state.spriteSets.values()) {
            this.#releaseSpriteSet(ENTRY);
        }
        this.#state.spriteSets.clear();
    }
    #ensureSpriteSets(forceAll = false) {
        const CONFIG_KEY = JSON.stringify([
            this.#compiled.sourceSha256,
            this.#state.qualityKey,
            this.#partInput.checked,
            Number(this.#resolutionInput.value),
            Number(this.#sampleIntervalInput.value),
            this.#device.stats.restores ?? 0,
        ]);
        if (this.#state.spriteNeedsRebuild || this.#state.preparationKey !== CONFIG_KEY) {
            this.#ensureResolution(Number(this.#resolutionInput.value));
            this.#clearSpriteSets();
            this.#state.spriteNeedsRebuild = false;
            this.#state.preparationKey = CONFIG_KEY;
            const PART_BYTES = this.#state.atlas?.stats.allocatedBytes ?? 0;
            this.#state.preparation = {
                generation: ++this.#state.preparationGeneration,
                status: 'preparing',
                completed: 0,
                total: this.#spriteClips.length * this.#spriteExpressions.length,
                estimatedBytes: this.#state.atlas?.stats.atlasBytes ?? 0,
                allocatedBytes: PART_BYTES,
                budgetBytes: this.#atlasBudgetBytes,
                partAtlasBytes: PART_BYTES,
                cpuMs: this.#state.bakeCpuMs ?? 0,
                entries: [],
            };
        }
        const PREPARATION = this.#state.preparation;
        if (PREPARATION.status !== 'preparing') {
            return true;
        }
        const ATTEMPTS = forceAll ? PREPARATION.total - PREPARATION.completed : 1;
        for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
            const INDEX = PREPARATION.completed;
            const CLIP = this.#spriteClips[Math.floor(INDEX / this.#spriteExpressions.length)];
            const EXPRESSION = this.#spriteExpressions[INDEX % this.#spriteExpressions.length];
            const KEY = this.#spriteKey(CLIP, EXPRESSION);
            const ENTRY_STARTED = performance.now();
            let baker = null;
            let resource = null;
            let reason = null;
            let plannedBytes = 0;
            let bakeCount = 0;
            try {
                baker = createVectorSpriteAtlas(this.#context, this.#compiled, {
                    clip: CLIP,
                    expression: EXPRESSION,
                    sampleIntervalMs: Number(this.#sampleIntervalInput.value),
                    pixelsPerUnit: Number(this.#resolutionInput.value) / Math.max(this.#viewBox[2], this.#viewBox[3]),
                    padding: 2,
                });
                plannedBytes = baker.stats.atlasBytes;
                PREPARATION.estimatedBytes += plannedBytes;
                if (baker.stats.reason) {
                    reason = baker.stats.reason;
                } else if (PREPARATION.allocatedBytes + plannedBytes > this.#atlasBudgetBytes) {
                    reason = 'manifestBudgetExceeded';
                } else {
                    const RESULT = baker.bake();
                    bakeCount = baker.stats.bakeCount;
                    if (RESULT.backend === 'sprite' && baker.region && baker.definition) {
                        resource = createSpriteAnimation(this.#context, baker.region, baker.definition);
                        PREPARATION.allocatedBytes += baker.stats.allocatedBytes;
                    } else {
                        reason = RESULT.reason ?? baker.stats.reason ?? 'spriteUnavailable';
                    }
                }
            } catch (error) {
                reason = error.message;
                resource?.dispose();
                resource = null;
            }
            if (!resource) {
                baker?.dispose();
                baker = null;
            }
            const ENTRY = {
                key: KEY,
                clip: CLIP,
                expression: EXPRESSION,
                baker,
                resource,
                reason,
                plannedBytes,
                bakeCount,
                players: new Map(),
                bakeCpuMs: performance.now() - ENTRY_STARTED,
            };
            this.#state.spriteSets.set(KEY, ENTRY);
            PREPARATION.entries.push({
                key: KEY,
                clip: CLIP,
                expression: EXPRESSION,
                reason,
                ready: Boolean(resource),
                bakeCount,
                atlasBytes: plannedBytes,
                allocatedBytes: baker?.stats.allocatedBytes ?? 0,
            });
            PREPARATION.completed++;
            PREPARATION.cpuMs += performance.now() - ENTRY_STARTED;
            this.#setStatus(`Sprite preparation ${PREPARATION.completed}/${PREPARATION.total}`);
            this.#preparationMetrics.textContent = `${PREPARATION.completed}/${PREPARATION.total} prepared · estimated ${PREPARATION.estimatedBytes.toLocaleString()} B · allocated ${PREPARATION.allocatedBytes.toLocaleString()} / ${this.#atlasBudgetBytes.toLocaleString()} B`;
        }
        if (PREPARATION.completed === PREPARATION.total) {
            PREPARATION.status =
                PREPARATION.entries.every((entry) => entry.ready) && (!this.#partInput.checked || this.#state.atlas)
                    ? 'ready'
                    : 'degraded';
            const FIRST_FAILURE = PREPARATION.entries.find((entry) => !entry.ready);
            this.#setStatus(
                `Atlas preparation ${PREPARATION.completed}/${PREPARATION.total} · ${PREPARATION.status}${FIRST_FAILURE ? ` · ${FIRST_FAILURE.clip}/${FIRST_FAILURE.expression}: ${FIRST_FAILURE.reason}` : ''} · ${PREPARATION.allocatedBytes.toLocaleString()} / ${this.#atlasBudgetBytes.toLocaleString()} B`,
                PREPARATION.status !== 'ready',
            );
        }
        return PREPARATION.status !== 'preparing';
    }
    #spriteKey(clip, expression = this.#expressionInput.value) {
        return JSON.stringify([
            this.#compiled.sourceSha256,
            this.#state.qualityKey,
            clip,
            expression,
            Number(this.#resolutionInput.value),
            Number(this.#sampleIntervalInput.value),
        ]);
    }
    #qualitySnapshot() {
        const GEOMETRY = this.#compiled.geometry;
        const EXPRESSION_INDICES = GEOMETRY.expressionIndices?.[this.#expressionInput.value] ?? GEOMETRY.indices;
        const EXPRESSION_BYTES = Object.values(GEOMETRY.expressionIndices ?? {}).reduce(
            (sum, indices) => sum + indices.byteLength,
            0,
        );
        return {
            key: this.#state.qualityKey,
            generation: this.#state.qualityAppliedGeneration,
            loadStatus: this.#state.qualityLoading ? 'loading' : 'ready',
            curveSegments: this.#compiled.compilerOptions.curveSegments,
            strokeArcDivisions: this.#compiled.compilerOptions.strokeArcDivisions,
            compileCount: this.#state.compileCount,
            compileWallMs: this.#state.compileWallMs,
            loadWallMs: this.#state.loadWallMs,
            sourceVertexCount: GEOMETRY.vertices.length / 11,
            expressionTriangles: EXPRESSION_INDICES.length / 3,
            cpuSourceGeometryBytes: GEOMETRY.vertices.byteLength + GEOMETRY.indices.byteLength + EXPRESSION_BYTES,
        };
    }
    #tradeoffSnapshot(submitMs, gpuMs, atlasStats, spriteSets, deviceStats) {
        const QUALITY = this.#qualitySnapshot();
        const SELECTED_SPRITE = this.#state.spriteSets.get(
            this.#spriteKey(this.#clipInput.value, this.#expressionInput.value),
        );
        const BENCHMARK = this.#state.benchmark?.key === this.#benchmarkConfigKey() ? this.#state.benchmark : null;
        const PATHS = {};
        for (const SIDE of this.#comparisonModes()) {
            const METHOD = BENCHMARK?.methods.find((entry) => entry.mode === SIDE);
            const FULL_PATH = this.#modeInput.value === SIDE;
            PATHS[SIDE] = {
                scope: METHOD ? 'sequential' : FULL_PATH ? 'current full viewport' : 'not individually measured',
                uniqueVerticesPerActor:
                    SIDE === 'vector'
                        ? QUALITY.sourceVertexCount
                        : SIDE === 'raster'
                          ? atlasStats
                              ? atlasStats.runCount * 4
                              : null
                          : 4,
                geometryTrianglesPerActor:
                    SIDE === 'vector'
                        ? QUALITY.expressionTriangles
                        : SIDE === 'raster'
                          ? atlasStats
                              ? atlasStats.runCount * 2
                              : null
                          : 2,
                drawCalls: METHOD?.drawCalls?.p50 ?? null,
                liveDrawCalls: FULL_PATH ? deviceStats.drawCalls - this.#state.renderBaseline.drawCalls : null,
                fps: METHOD?.fps ?? null,
                liveFps: FULL_PATH ? this.#state.fps : null,
                submitMsP50: METHOD?.submitMs.p50 ?? null,
                submitMsP95: METHOD?.submitMs.p95 ?? null,
                liveSubmitMs: FULL_PATH ? submitMs : null,
                gpuMsP50: METHOD?.gpuMs.p50 ?? null,
                gpuMsP95: METHOD?.gpuMs.p95 ?? null,
                liveGpuMs: FULL_PATH ? gpuMs : null,
                gpuStatus:
                    METHOD?.gpuMs.status ??
                    (FULL_PATH
                        ? gpuMs === null
                            ? 'pending or unsupported'
                            : 'available'
                        : 'not individually measured'),
                logicalRgbaBytes:
                    SIDE === 'vector'
                        ? 0
                        : SIDE === 'raster'
                          ? (atlasStats?.allocatedBytes ?? null)
                          : (SELECTED_SPRITE?.baker?.stats.allocatedBytes ?? null),
                initialPrepareMs:
                    SIDE === 'vector'
                        ? null
                        : SIDE === 'raster'
                          ? this.#state.bakeCpuMs
                          : spriteSets.length
                            ? spriteSets.reduce((sum, entry) => sum + entry.bakeCpuMs, 0)
                            : null,
                submittedTriangles: FULL_PATH ? (deviceStats.vertices - this.#state.renderBaseline.vertices) / 3 : null,
            };
        }
        return {
            paths: PATHS,
            activeCpuSourceGeometryBytes: QUALITY.cpuSourceGeometryBytes,
            retainedMeshBytes: this.#meshes.stats().retainedBytes,
            selectedSpriteLogicalRgbaBytes: PATHS.sprite.logicalRgbaBytes,
            partLogicalRgbaBytes: PATHS.raster?.logicalRgbaBytes ?? 0,
            allPreparedAtlasBytes: this.#state.preparation?.allocatedBytes ?? null,
            gpuTextureBytesIncludingTargets: deviceStats.gpuTextureBytes,
            imageTexUploadDelta:
                this.#state.previousImageTexUploadCount === null
                    ? null
                    : deviceStats.imageTexUploadCount - this.#state.previousImageTexUploadCount,
        };
    }
    #showTradeoffTable(tradeoff, quality) {
        this.#byId('quality-metrics').textContent =
            `${quality.key} · curve ${quality.curveSegments} / stroke arc ${quality.strokeArcDivisions} · ${quality.loadStatus} · loader compilations ${quality.compileCount} · ${quality.loadWallMs === null ? 'build-precompiled or cached; compile wall time not separately measured' : `first loader call (fetch + SHA + compile) ${quality.loadWallMs.toFixed(1)} ms`}`;
        const FORMAT = (value, suffix = '') =>
            value === null || value === undefined ? 'not measured' : `${Number(value).toLocaleString()}${suffix}`;
        const ROWS = [
            ['Unique geometry vertices / actor', 'uniqueVerticesPerActor'],
            ['Geometry triangles / actor', 'geometryTrianglesPerActor'],
            ['Sequential draw calls p50', 'drawCalls'],
            ['Sequential FPS', 'fps'],
            ['Sequential CPU submit p50 / p95 ms', 'submitMsP50', 'submitMsP95'],
            ['Sequential GPU p50 / p95 ms', 'gpuMsP50', 'gpuMsP95'],
            ['Live full-path draw calls', 'liveDrawCalls'],
            ['Live submitted triangles', 'submittedTriangles'],
            ['Live shared RAF FPS', 'liveFps'],
            ['Live full-path CPU submit ms', 'liveSubmitMs'],
            ['Live full-path GPU ms', 'liveGpuMs'],
            ['Logical RGBA atlas bytes', 'logicalRgbaBytes'],
            ['Initial preparation ms', 'initialPrepareMs'],
        ];
        const TABLE = document.createElement('table');
        const HEADER = TABLE.createTHead().insertRow();
        for (const LABEL of [
            'Measure',
            ...this.#comparisonModes().map(
                (mode) => ({ vector: '벡터', raster: '부위 텍스처', sprite: '전체 스프라이트' })[mode],
            ),
        ]) {
            const CELL = document.createElement('th');
            CELL.textContent = LABEL;
            HEADER.append(CELL);
        }
        const BODY = TABLE.createTBody();
        for (const [LABEL, FIELD, P95] of ROWS) {
            const ROW = BODY.insertRow();
            const TITLE = ROW.insertCell();
            TITLE.textContent = LABEL;
            for (const SIDE of this.#comparisonModes()) {
                const PATH = tradeoff.paths[SIDE];
                const CELL = ROW.insertCell();
                CELL.textContent = P95
                    ? `${FORMAT(PATH[FIELD])} / ${FORMAT(PATH[P95])}${FIELD === 'gpuMsP50' ? ` (${PATH.gpuStatus})` : ''}`
                    : FORMAT(PATH[FIELD]);
            }
        }
        const NOTE = document.createElement('p');
        NOTE.textContent = `Current full-viewport submitted triangles exclude preparation draws and are measured only in single-path mode. CPU source geometry ${FORMAT(tradeoff.activeCpuSourceGeometryBytes, ' B')} (active descriptor only); MeshRenderer retained ${FORMAT(tradeoff.retainedMeshBytes, ' B')} (aggregate). Logical image bytes are RGBA target/sheet allocation, not physical VRAM or per-actor copies. Sprite initial preparation sums all 9 clip/expression sheets; the sprite image-byte column shows only the selected sheet. All 9 prepared atlases ${FORMAT(tradeoff.allPreparedAtlasBytes, ' B')}; Device GPU texture total ${FORMAT(tradeoff.gpuTextureBytesIncludingTargets, ' B')} already includes render-target color. Current-frame image upload delta ${FORMAT(tradeoff.imageTexUploadDelta)} (shared; not assigned to paths).`;
        this.#byId('tradeoff-table').replaceChildren(TABLE, NOTE);
    }
    #drawActors(side, positions) {
        let rasterDraws = 0;
        let vectorFallbacks = 0;
        const REASONS = new Set();
        for (let i = 0; i < this.#players.length; i++) {
            const OPTIONS = { matrix: positions[i] };
            if (side === 'vector') {
                this.#context.drawVectorActor(this.#players[i], OPTIONS);
                continue;
            }
            if (!this.#state.atlas) {
                this.#context.drawVectorActor(this.#players[i], OPTIONS);
                vectorFallbacks++;
                REASONS.add('atlas unavailable');
                continue;
            }
            const RESULT = this.#state.atlas.draw(this.#players[i], OPTIONS);
            if (RESULT.backend === 'raster') {
                rasterDraws++;
            } else {
                vectorFallbacks++;
                REASONS.add(RESULT.reason ?? 'vector fallback');
            }
        }
        return { rasterDraws, vectorFallbacks, reasons: [...REASONS] };
    }
    #drawSpriteActors(positions) {
        let spriteDraws = 0;
        let vectorFallbacks = 0;
        const REASONS = new Set();
        const PIXELS_PER_UNIT = Number(this.#resolutionInput.value) / Math.max(this.#viewBox[2], this.#viewBox[3]);
        for (let i = 0; i < this.#players.length; i++) {
            const VECTOR_PLAYER = this.#players[i];
            const ENTRY = this.#state.spriteSets.get(
                this.#spriteKey(VECTOR_PLAYER.currentClip, VECTOR_PLAYER.currentExpression),
            );
            const OPTIONS = { matrix: positions[i] };
            if (!ENTRY?.resource) {
                this.#context.drawVectorActor(VECTOR_PLAYER, OPTIONS);
                vectorFallbacks++;
                REASONS.add(ENTRY?.reason ?? 'spriteUnavailable');
                continue;
            }
            let spritePlayer = ENTRY.players.get(i);
            if (!spritePlayer) {
                spritePlayer = ENTRY.resource.createActor({
                    clip: VECTOR_PLAYER.currentClip,
                    startedAtMs: -this.#phaseFor(i, VECTOR_PLAYER.currentClip),
                });
                ENTRY.players.set(i, spritePlayer);
            }
            const MATRIX = positions[i].slice();
            MATRIX[0] /= PIXELS_PER_UNIT;
            MATRIX[1] /= PIXELS_PER_UNIT;
            MATRIX[2] /= PIXELS_PER_UNIT;
            MATRIX[3] /= PIXELS_PER_UNIT;
            spritePlayer.draw({ timeMs: this.#state.timeMs, matrix: MATRIX });
            spriteDraws++;
        }
        return { spriteDraws, vectorFallbacks, reasons: [...REASONS] };
    }
    #writeMetrics(cpuMs, animationMs, submitMs, pathCpuMs, rasterResult, spriteResult, updateReadout = true) {
        const POSES = this.#meshes.poseStats();
        const MESH_STATS = this.#meshes.stats();
        const ATLAS_STATS = this.#state.atlas?.stats ?? null;
        const GPU = this.#timer.result;
        const DEVICE_STATS = this.#device.stats;
        const VECTOR_TRIANGLES =
            (this.#compiled.geometry.expressionIndices?.[this.#expressionInput.value]?.length ??
                this.#compiled.geometry.indices.length) / 3;
        const SPRITE_SETS = [...this.#state.spriteSets.values()];
        const SPRITE_BYTES = SPRITE_SETS.reduce((sum, entry) => sum + entry.plannedBytes, 0);
        const SPRITE_ALLOCATED_BYTES = SPRITE_SETS.reduce(
            (sum, entry) => sum + (entry.baker?.stats.allocatedBytes ?? 0),
            0,
        );
        const SPRITE_FRAMES = SPRITE_SETS.reduce((sum, entry) => sum + (entry.baker?.stats?.frameCount ?? 0), 0);
        const SPRITE_BAKE_MS = SPRITE_SETS.reduce((sum, entry) => sum + entry.bakeCpuMs, 0);
        const PREPARATION = this.#state.preparation;
        const GPU_CURRENT =
            GPU.label?.mode === this.#modeInput.value &&
            GPU.label?.quality === this.#state.qualityKey &&
            GPU.label?.scene === this.#sceneInput.value &&
            GPU.label?.seed === Number(this.#seedInput.value) &&
            GPU.label?.pixelSize === Number(this.#pixelSizeInput.value) &&
            GPU.label?.spread === Number(this.#spreadInput.value) &&
            GPU.label?.clip === this.#clipInput.value &&
            GPU.label?.expression === this.#expressionInput.value &&
            GPU.label?.mixed === this.#mixedInput.checked &&
            GPU.label?.zoom === Number(this.#zoomInput.value) &&
            GPU.label?.count === this.#players.length &&
            GPU.label?.resolution === Number(this.#resolutionInput.value) &&
            GPU.label?.sampleIntervalMs === Number(this.#sampleIntervalInput.value);
        const GPU_MS = GPU_CURRENT ? GPU.ms : null;
        if (
            !this.#benchmarkRunning &&
            this.#state.benchmark &&
            this.#state.benchmark.key !== this.#benchmarkConfigKey()
        ) {
            this.#state.benchmark = null;
            document.querySelector('.benchmark-results').textContent =
                'Previous measurement is stale after a scene, display, or graphics change. Run the comparison again.';
        }
        const QUALITY = this.#qualitySnapshot();
        const TRADEOFF = this.#tradeoffSnapshot(submitMs, GPU_MS, ATLAS_STATS, SPRITE_SETS, DEVICE_STATS);
        if (updateReadout) {
            this.#byId('part-label').textContent = rasterResult.vectorFallbacks
                ? `부위 텍스처 · 벡터 대체 ${rasterResult.vectorFallbacks}/${this.#players.length}`
                : '부위 텍스처';
            this.#byId('sprite-label').textContent = spriteResult.vectorFallbacks
                ? `전체 스프라이트 · 벡터 대체 ${spriteResult.vectorFallbacks}/${this.#players.length}`
                : '전체 스프라이트';
            const GPU_TEXT = GPU_MS === null ? GPU.condition : `${GPU_MS.toFixed(2)} ms (${GPU.condition})`;
            const BENCHMARK_CURRENT = this.#state.benchmark?.key === this.#benchmarkConfigKey();
            for (const [SIDE, CARD] of [
                ['vector', this.#byId('vector-card')],
                ['raster', this.#byId('raster-card')],
                ['sprite', this.#byId('sprite-card')],
            ]) {
                if (!this.#comparisonModes().includes(SIDE)) {
                    continue;
                }
                const METHOD = BENCHMARK_CURRENT
                    ? this.#state.benchmark.methods.find((item) => item.mode === SIDE)
                    : null;
                if (METHOD) {
                    CARD.querySelector('.fps').textContent = `Sequential ${this.#benchmarkValue(METHOD.fps, ' FPS')}`;
                    CARD.querySelector('.cpu-label').textContent = 'Submit p50 / p95';
                    CARD.querySelector('.cpu').textContent =
                        `${this.#benchmarkValue(METHOD.submitMs.p50)} / ${this.#benchmarkValue(METHOD.submitMs.p95)}`;
                    const GPU_STATS = METHOD.gpuMs;
                    const COVERAGE = `${GPU_STATS.count}/${GPU_STATS.expectedCount ?? METHOD.measuredFrames}`;
                    CARD.querySelector('.gpu').textContent =
                        GPU_STATS.status === 'available'
                            ? `${this.#benchmarkValue(GPU_STATS.p50)} / ${this.#benchmarkValue(GPU_STATS.p95)} (${COVERAGE})`
                            : `${GPU_STATS.status} (${COVERAGE})`;
                } else {
                    CARD.querySelector('.fps').textContent =
                        this.#state.fps === null
                            ? 'Shared RAF unavailable'
                            : `Shared RAF ${this.#state.fps.toFixed(1)} FPS`;
                    // Split calls can flush the previous path's pending mesh. Only
                    // a full-viewport submission includes its own final flush.
                    const FULL_PATH = this.#modeInput.value === SIDE;
                    CARD.querySelector('.cpu-label').textContent = FULL_PATH
                        ? 'Live submit (incl. flush)'
                        : 'CPU timing';
                    CARD.querySelector('.cpu').textContent = FULL_PATH
                        ? `${submitMs.toFixed(2)} ms`
                        : 'Use sequential comparison';
                    CARD.querySelector('.gpu').textContent =
                        GPU_MS !== null && this.#modeInput.value === SIDE ? `${GPU_MS.toFixed(2)} ms` : 'unavailable';
                }
            }
            this.#frameMetrics.textContent =
                `${this.#modeInput.value.startsWith('split') ? 'Shared visible paths' : 'Current full viewport'} · ` +
                `CPU 전체 ${cpuMs.toFixed(2)} ms (동작 준비 ${animationMs.toFixed(2)} / 제출 ${submitMs.toFixed(2)} ms) · ` +
                `GPU ${GPU_TEXT} · 드로우 ${DEVICE_STATS.drawCalls}회 · ` +
                `버퍼 업로드 ${DEVICE_STATS.bufferBytes.toLocaleString()} B · 텍스처 업로드 ${DEVICE_STATS.textureBytes.toLocaleString()} B`;
            this.#bakeMetrics.textContent = !this.#partInput.checked
                ? '부위 텍스처 OFF · 준비/보유 이미지 메모리 0 B'
                : ATLAS_STATS
                  ? `${this.#resolutionInput.value}px / 큰 축 · 굽기 ${ATLAS_STATS.bakeCpuMs.toFixed(1)} ms (호출 벽시계 ${this.#state.bakeCpuMs?.toFixed(1) ?? '—'} ms) · ` +
                    `${ATLAS_STATS.runCount}개 부위 그림 · ${ATLAS_STATS.atlasWidth}×${ATLAS_STATS.atlasHeight} · ` +
                    `${ATLAS_STATS.atlasBytes.toLocaleString()} B · 굽기 ${ATLAS_STATS.bakeCount}회`
                  : `래스터 아틀라스를 사용할 수 없습니다 · 시도 ${this.#state.bakeCpuMs?.toFixed(1) ?? '—'} ms`;
            this.#spriteMetrics.textContent =
                `${this.#sampleIntervalInput.value}ms 간격 · ${SPRITE_FRAMES}프레임 · 처음 굽기 ${SPRITE_BAKE_MS.toFixed(1)} ms · ` +
                `아틀라스 ${SPRITE_BYTES.toLocaleString()} B · 프레임 선택 오차 최대 ${this.#sampleIntervalInput.value}ms · ` +
                `스프라이트 ${spriteResult.spriteDraws}개 / 벡터 대체 ${spriteResult.vectorFallbacks}개` +
                (spriteResult.reasons.length ? ` (${spriteResult.reasons.join(', ')})` : '');
            const FAILED_PREPARATIONS = PREPARATION?.entries.filter((entry) => !entry.ready) ?? [];
            this.#preparationMetrics.textContent = PREPARATION
                ? `${PREPARATION.status} ${PREPARATION.completed}/${PREPARATION.total} · planned ${PREPARATION.estimatedBytes.toLocaleString()} B · allocated ${PREPARATION.allocatedBytes.toLocaleString()} / ${PREPARATION.budgetBytes.toLocaleString()} B · initial CPU ${PREPARATION.cpuMs.toFixed(1)} ms · ${PREPARATION.entries.filter((entry) => entry.ready).length} sprite layers of one texture array${FAILED_PREPARATIONS.length ? ` · ${FAILED_PREPARATIONS.map((entry) => `${entry.clip}/${entry.expression}:${entry.reason}`).join(', ')}` : ''}`
                : 'Preparing atlas manifest…';
            this.#pathMetrics.textContent =
                `SVG SHA ${this.#compiled.sourceSha256.slice(0, 12)} · 래스터 ${rasterResult.rasterDraws}개 · 벡터 대체 ${rasterResult.vectorFallbacks}개` +
                (rasterResult.reasons.length ? ` (${rasterResult.reasons.join(', ')})` : '') +
                ` · GPU pose ${POSES?.gpuDrawInstances ?? 0}개 · CPU pose ${POSES?.cpuDrawInstances ?? 0}개 · ` +
                `GPU 버퍼 ${DEVICE_STATS.gpuBufferBytes.toLocaleString()} B · GPU 텍스처 ${DEVICE_STATS.gpuTextureBytes.toLocaleString()} B · ` +
                `메시 업로드 ${MESH_STATS.geometryBytesUploaded.toLocaleString()} B · ` +
                `선택 표정 벡터 ${VECTOR_TRIANGLES} 삼각형 / 부위 atlas ${ATLAS_STATS ? ATLAS_STATS.runCount * 2 : 0} 삼각형 · ` +
                `${this.#hardware.backend} · ${this.#hardware.renderer} · ${this.#hardware.vendor}`;
            this.#byId('memory-metrics').textContent =
                `GPU buffers ${DEVICE_STATS.gpuBufferBytes.toLocaleString()} B · textures ${DEVICE_STATS.gpuTextureBytes.toLocaleString()} B (render-target color included) · render targets ${DEVICE_STATS.gpuRenderTargetBytes.toLocaleString()} B (overlap with textures; do not sum)`;
            this.#showTradeoffTable(TRADEOFF, QUALITY);
        }
        this.#state.last = {
            comparisonModes: this.#comparisonModes(),
            frame: this.#state.frameOrdinal,
            assetId: this.#compiled.metadata.id,
            sourceSha256: this.#compiled.sourceSha256,
            mode: this.#modeInput.value,
            layout: this.#state.layout,
            count: this.#players.length,
            clip: this.#clipInput.value,
            expression: this.#expressionInput.value,
            zoom: Number(this.#zoomInput.value),
            mixed: this.#mixedInput.checked,
            phaseSignature: Array.from({ length: Math.min(this.#players.length, 8) }, (_, index) =>
                this.#phaseFor(index, this.#clipFor(index)),
            ).join(','),
            quality: QUALITY,
            tradeoff: TRADEOFF,
            resolution: Number(this.#resolutionInput.value),
            timeMs: this.#state.timeMs,
            cpuMs,
            animationMs,
            submitMs,
            gpuMs: GPU_MS,
            gpuStatus: GPU.condition,
            gpuDiscardedCount: GPU.discardedCount,
            drawCalls: DEVICE_STATS.drawCalls,
            renderDrawCalls: DEVICE_STATS.drawCalls - this.#state.renderBaseline.drawCalls,
            renderTrianglesSubmitted: (DEVICE_STATS.vertices - this.#state.renderBaseline.vertices) / 3,
            uploadedBytes: DEVICE_STATS.bufferBytes,
            textureBytes: DEVICE_STATS.textureBytes,
            gpuBufferBytes: DEVICE_STATS.gpuBufferBytes,
            gpuTextureBytes: DEVICE_STATS.gpuTextureBytes,
            gpuRenderTargetBytes: DEVICE_STATS.gpuRenderTargetBytes,
            pathCpuMs,
            fps: this.#state.fps,
            imageTexUploadCount: DEVICE_STATS.imageTexUploadCount,
            imageTexUploadBytes: DEVICE_STATS.imageTexUploadBytes,
            atlas: ATLAS_STATS,
            bakeCpuMs: this.#state.bakeCpuMs,
            poses: POSES,
            rasterResult,
            spriteResult,
            preparation: PREPARATION
                ? { ...PREPARATION, entries: PREPARATION.entries.map((entry) => ({ ...entry })) }
                : null,
            sprite: {
                sampleIntervalMs: Number(this.#sampleIntervalInput.value),
                quantizationMaxMs: Number(this.#sampleIntervalInput.value),
                frameCount: SPRITE_FRAMES,
                atlasBytes: SPRITE_BYTES,
                allocatedBytes: SPRITE_ALLOCATED_BYTES,
                bakeCpuMs: SPRITE_BAKE_MS,
                sets: SPRITE_SETS.map((entry) => ({
                    key: entry.key,
                    clip: entry.clip,
                    expression: entry.expression,
                    reason: entry.reason,
                    ready: Boolean(entry.resource),
                    bakeCount: entry.bakeCount,
                    atlasBytes: entry.plannedBytes,
                    stats: entry.baker?.stats ?? null,
                })),
            },
            playbackRate: Number(this.#playbackRateInput.value),
            sourceTriangles: this.#compiled.geometry.indices.length / 3,
            vectorTriangles: VECTOR_TRIANGLES,
            rasterTriangles: ATLAS_STATS ? ATLAS_STATS.runCount * 2 : 0,
            backend: this.#hardware.backend,
            renderer: this.#hardware.renderer,
            vendor: this.#hardware.vendor,
            canvasWidth: this.#canvas.width,
            canvasHeight: this.#canvas.height,
        };
        this.#state.previousImageTexUploadCount = DEVICE_STATS.imageTexUploadCount;
    }
    #render = (now, forcePreparation = false, updateReadout = true) => {
        this.#frameHandle = null;
        if (this.#state.disposed) {
            return;
        }
        if (this.#state.contextLost || this.#device.state === 'lost' || this.#device.gl.isContextLost()) {
            this.#state.contextLost = true;
            this.#state.ready = false;
            this.#state.previousFrameMs = null;
            this.#setStatus('그래픽 화면을 복구하고 있습니다. 재생 시간은 멈춰 있습니다.');
            this.#scheduleNextFrame();
            return;
        }
        if (this.#state.qualityLoading) {
            this.#state.ready = false;
            this.#state.previousFrameMs = null;
            this.#scheduleNextFrame();
            return;
        }
        if (this.#device.state !== 'ready') {
            this.#state.error = `그래픽 장치 상태: ${this.#device.state}`;
            this.#state.ready = false;
            this.#setStatus(this.#state.error, true);
            this.#disposeComparison();
            return;
        }
        try {
            const STARTED = performance.now();
            if (this.#state.autoRender) {
                this.#state.fpsSamples.push(now);
                while (this.#state.fpsSamples.length > 1 && now - this.#state.fpsSamples[0] > 1000) {
                    this.#state.fpsSamples.shift();
                }
                this.#state.fps =
                    this.#state.fpsSamples.length > 1
                        ? ((this.#state.fpsSamples.length - 1) * 1000) / (now - this.#state.fpsSamples[0])
                        : null;
            }
            this.#timer.poll();
            if (this.#state.previousFrameMs !== null && this.#state.playing) {
                this.#state.timeMs +=
                    Math.max(0, Math.min(80, now - this.#state.previousFrameMs)) *
                    Number(this.#playbackRateInput.value);
                const CLIP = this.#compiled.metadata.clips[this.#clipInput.value];
                if (CLIP.loop === 'once' && this.#state.timeMs >= CLIP.durationMs) {
                    this.#state.timeMs = CLIP.durationMs;
                    this.#state.playing = false;
                }
            }
            this.#state.previousFrameMs = now;
            this.#synchronizePlayers();
            this.#synchronizeTimeControl();
            const RECT = this.#canvas.getBoundingClientRect();
            const DPR = Math.min(2, devicePixelRatio || 1);
            const CSS_WIDTH = Math.max(1, RECT.width);
            const CSS_HEIGHT = Math.max(1, RECT.height);
            const WIDTH = Math.max(1, Math.round(CSS_WIDTH * DPR));
            const HEIGHT = Math.max(1, Math.round(CSS_HEIGHT * DPR));
            this.#context.beginFrame({ width: WIDTH, height: HEIGHT, clearColor: [0, 0, 0, 0] });
            this.#context.scale(WIDTH / CSS_WIDTH, HEIGHT / CSS_HEIGHT);
            const MODE = this.#modeInput.value;
            const POINTS = this.#layoutPoints(this.#players.length);
            this.#state.layout = {
                scene: this.#sceneInput.value,
                coordinateSpace: 'normalized-panel',
                seed: Number(this.#seedInput.value),
                pixelSize: Number(this.#pixelSizeInput.value),
                spread: Number(this.#spreadInput.value),
                positionSignature: (this.#sceneInput.value === 'single' ? POINTS : this.#layoutPoints(8))
                    .map((point) => point.map((value) => value.toFixed(8)).join(','))
                    .join(';'),
                positions: POINTS.slice(0, 8).map((point) => point.slice()),
            };
            const PREPARATION_STARTED = performance.now();
            this.#ensureAtlas();
            const PREPARED = this.#ensureSpriteSets(forcePreparation);
            const PREPARATION_MS = performance.now() - PREPARATION_STARTED;
            if (!PREPARED) {
                this.#context.endFrame();
                this.#state.ready = false;
                this.#state.previousFrameMs = null;
                this.#scheduleNextFrame();
                return;
            }
            this.#state.renderBaseline = {
                drawCalls: this.#device.stats.drawCalls,
                vertices: this.#device.stats.vertices,
            };
            const QUERY = this.#timer.begin({
                frame: ++this.#state.frameOrdinal,
                mode: this.#modeInput.value,
                quality: this.#state.qualityKey,
                scene: this.#sceneInput.value,
                seed: Number(this.#seedInput.value),
                pixelSize: Number(this.#pixelSizeInput.value),
                spread: Number(this.#spreadInput.value),
                clip: this.#clipInput.value,
                expression: this.#expressionInput.value,
                mixed: this.#mixedInput.checked,
                zoom: Number(this.#zoomInput.value),
                count: this.#players.length,
                resolution: Number(this.#resolutionInput.value),
                sampleIntervalMs: Number(this.#sampleIntervalInput.value),
            });
            const ANIMATION_START = performance.now();
            const VECTOR_PLAYERS =
                MODE === 'sprite'
                    ? this.#players.filter(
                          (player) =>
                              !this.#state.spriteSets.get(this.#spriteKey(player.currentClip, player.currentExpression))
                                  ?.resource,
                      )
                    : this.#players;
            for (const PLAYER of VECTOR_PLAYERS) {
                PLAYER.seek(this.#state.timeMs);
                PLAYER.preparePose();
            }
            if (VECTOR_PLAYERS.length) {
                this.#meshes.preparePoses();
            }
            const ANIMATION_MS = performance.now() - ANIMATION_START;
            const SUBMIT_START = performance.now();
            const PATH_CPU_MS = { vector: null, raster: null, sprite: null };
            if (MODE === 'vector' || MODE === 'split' || MODE === 'split2' || MODE === 'split3') {
                const PATH_START = performance.now();
                this.#drawActors('vector', this.#cameraLayout('vector', CSS_WIDTH, CSS_HEIGHT, POINTS));
                PATH_CPU_MS.vector = performance.now() - PATH_START;
            }
            const RASTER_START = performance.now();
            const RASTER_RESULT =
                MODE === 'raster' || MODE === 'split' || MODE === 'split3'
                    ? this.#drawActors('raster', this.#cameraLayout('raster', CSS_WIDTH, CSS_HEIGHT, POINTS))
                    : { rasterDraws: 0, vectorFallbacks: 0, reasons: [] };
            if (MODE === 'raster' || MODE === 'split' || MODE === 'split3') {
                PATH_CPU_MS.raster = performance.now() - RASTER_START;
            }
            const SPRITE_START = performance.now();
            const SPRITE_RESULT =
                MODE === 'sprite' || MODE === 'split2' || MODE === 'split3'
                    ? this.#drawSpriteActors(this.#cameraLayout('sprite', CSS_WIDTH, CSS_HEIGHT, POINTS))
                    : { spriteDraws: 0, vectorFallbacks: 0, reasons: [] };
            if (MODE === 'sprite' || MODE === 'split2' || MODE === 'split3') {
                PATH_CPU_MS.sprite = performance.now() - SPRITE_START;
            }
            this.#context.flush();
            const SUBMIT_MS = performance.now() - SUBMIT_START;
            this.#timer.end(QUERY);
            this.#context.endFrame();
            const CPU_MS = Math.max(0, performance.now() - STARTED - PREPARATION_MS);
            if (!this.#state.autoRender || now >= this.#nextReadoutMs || !this.#state.ready) {
                this.#writeMetrics(
                    CPU_MS,
                    ANIMATION_MS,
                    SUBMIT_MS,
                    PATH_CPU_MS,
                    RASTER_RESULT,
                    SPRITE_RESULT,
                    updateReadout,
                );
                this.#nextReadoutMs = now + 250;
            } else {
                this.#writeMetrics(CPU_MS, ANIMATION_MS, SUBMIT_MS, PATH_CPU_MS, RASTER_RESULT, SPRITE_RESULT, false);
            }
            this.#state.ready = true;
        } catch (error) {
            if (this.#device.gl.isContextLost() || this.#device.state === 'lost') {
                this.#state.contextLost = true;
                this.#state.ready = false;
                this.#state.previousFrameMs = null;
                this.#scheduleNextFrame();
                return;
            }
            this.#state.ready = false;
            this.#state.error = error.message;
            this.#setStatus(error.message, true);
            console.error(error);
            this.#disposeComparison();
        }
        this.#scheduleNextFrame();
    };
    #disposeComparison = () => {
        this.#stopAccumulation();
        if (this.#state.disposed) {
            return false;
        }
        this.#state.disposed = true;
        this.#state.qualityGeneration++;
        this.#qualityLoader.dispose();
        this.#qualityCache.clear();
        if (this.#frameHandle !== null) {
            cancelAnimationFrame(this.#frameHandle);
            this.#frameHandle = null;
        }
        if (!this.#state.contextLost && !this.#device.gl.isContextLost()) {
            this.#timer.dispose();
        }
        for (const PLAYER of this.#players.splice(0)) {
            PLAYER.dispose();
        }
        this.#clearSpriteSets();
        this.#state.atlas?.dispose();
        this.#state.atlas = null;
        this.#context.dispose();
        this.#device.dispose();
        return true;
    };
}

new VectorAssetsRasterComparisonSession().start();
