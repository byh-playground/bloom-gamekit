class AudioSynthesis {
    static validateRecipe(recipe) {
        if (!recipe || !Array.isArray(recipe.layers) || !recipe.layers.length) {
            throw new TypeError('sound.layers required');
        }
        for (const LAYER of recipe.layers) {
            if (
                !['tone', 'noise', 'buffer'].includes(LAYER.kind) ||
                !Number.isFinite(LAYER.ms) ||
                LAYER.ms <= 0 ||
                LAYER.ms > 10000 ||
                !Number.isFinite(LAYER.gain) ||
                LAYER.gain < 0 ||
                LAYER.gain > 1 ||
                !Number.isFinite(LAYER.delay ?? 0) ||
                (LAYER.delay ?? 0) < 0
            ) {
                throw new RangeError('finite bounded layer duration/gain/delay required');
            }
            if (
                LAYER.kind === 'tone' &&
                (!Number.isFinite(LAYER.hz) ||
                    LAYER.hz <= 0 ||
                    !Number.isFinite(LAYER.end) ||
                    LAYER.end <= 0 ||
                    !['sine', 'square', 'triangle', 'sawtooth'].includes(LAYER.type))
            ) {
                throw new RangeError('valid tone frequency/type required');
            }
            if (LAYER.kind === 'noise' && (!Number.isFinite(LAYER.hz) || LAYER.hz <= 0)) {
                throw new RangeError('noise cutoff required');
            }
        }
    }

    // Per-layer equalizer bands: type lowshelf|highshelf|peaking|notch, hz 20..20000, gainDb -24..24 (required for shelves and peaking), q 0.1..18.
    static validBedEq(eq) {
        const IN_RANGE = (value, low, high) => Number.isFinite(value) && value >= low && value <= high;
        return (
            Array.isArray(eq) &&
            eq.length <= 8 &&
            eq.every(
                (band) =>
                    band !== null &&
                    typeof band === 'object' &&
                    EQ_TYPES.includes(band.type) &&
                    IN_RANGE(band.hz, 20, 20000) &&
                    (band.type === 'notch' ? band.gainDb === undefined : IN_RANGE(band.gainDb, -24, 24)) &&
                    (band.q === undefined || IN_RANGE(band.q, 0.1, 18)),
            )
        );
    }

    static validBedCompressor(compressor) {
        const IN_RANGE = (value, low, high) => Number.isFinite(value) && value >= low && value <= high;
        return (
            compressor !== null &&
            typeof compressor === 'object' &&
            IN_RANGE(compressor.threshold, -100, 0) &&
            IN_RANGE(compressor.ratio, 1, 20) &&
            (compressor.knee === undefined || IN_RANGE(compressor.knee, 0, 40)) &&
            (compressor.attackMs === undefined || IN_RANGE(compressor.attackMs, 0, 1000)) &&
            (compressor.releaseMs === undefined || IN_RANGE(compressor.releaseMs, 0, 1000))
        );
    }

    static validateBed(recipe) {
        if (!recipe || !Array.isArray(recipe.layers) || !recipe.layers.length) {
            throw new TypeError('bed.layers required');
        }
        for (const LAYER of recipe.layers) {
            if ('lfoHz' in LAYER || 'lfoDepth' in LAYER) {
                throw new TypeError('bed layer lfoHz/lfoDepth were replaced by lfos: [{ hz, depth }]');
            }
            const LFOS = LAYER.lfos ?? [];
            if (
                (LAYER.kind !== 'noise' && LAYER.kind !== 'buffer') ||
                (LAYER.kind === 'buffer' && (typeof LAYER.bufferId !== 'string' || !LAYER.bufferId)) ||
                ((LAYER.kind === 'noise' || LAYER.type !== undefined) &&
                    (!Number.isFinite(LAYER.hz) || LAYER.hz <= 0)) ||
                !Number.isFinite(LAYER.gain) ||
                LAYER.gain < 0 ||
                LAYER.gain > 1 ||
                !BED_FILTERS.includes(LAYER.type ?? 'lowpass') ||
                !(LAYER.q === undefined || (Number.isFinite(LAYER.q) && LAYER.q > 0 && LAYER.q <= 30)) ||
                !Number.isFinite(LAYER.pan ?? 0) ||
                Math.abs(LAYER.pan ?? 0) > 1 ||
                !Number.isFinite(LAYER.offsetMs ?? 0) ||
                (LAYER.offsetMs ?? 0) < 0 ||
                (LAYER.offsetMs ?? 0) > 60000 ||
                !(
                    LAYER.lowCutHz === undefined ||
                    (Number.isFinite(LAYER.lowCutHz) && LAYER.lowCutHz >= 10 && LAYER.lowCutHz <= 400)
                ) ||
                !(LAYER.eq === undefined || AudioSynthesis.validBedEq(LAYER.eq)) ||
                !(LAYER.compressor === undefined || AudioSynthesis.validBedCompressor(LAYER.compressor)) ||
                !Array.isArray(LFOS) ||
                LFOS.length > 4 ||
                LFOS.some(
                    (lfo) =>
                        !Number.isFinite(lfo?.hz) ||
                        lfo.hz < 0.01 ||
                        lfo.hz > 20 ||
                        !Number.isFinite(lfo.depth) ||
                        lfo.depth < 0 ||
                        lfo.depth > 1,
                ) ||
                LFOS.reduce((sum, lfo) => sum + lfo.depth, 0) > 1
            ) {
                throw new RangeError(
                    'bed layers are noise {hz} or buffer {bufferId} (hz only with a type), gain 0..1, optional type lowpass|bandpass|highpass, q 0..30, lowCutHz 10..400, eq up to 8 bands {type lowshelf|highshelf|peaking|notch, hz 20..20000, gainDb -24..24, q?}, compressor {threshold -100..0, ratio 1..20, knee?, attackMs?, releaseMs?}, pan -1..1, offsetMs 0..60000 and up to 4 lfos {hz 0.01..20, depth 0..1} whose depths sum to at most 1',
                );
            }
        }
    }

    static clampPan(value) {
        return Number.isFinite(value) ? Math.max(-1, Math.min(1, value)) : 0;
    }

    static clampDetune(value) {
        return Number.isFinite(value) ? Math.max(-MAX_DETUNE_CENTS, Math.min(MAX_DETUNE_CENTS, value)) : 0;
    }

    // Moves an AudioParam from its current value to target over rampMs (instantly when rampMs <= 0).
    static rampParam(param, target, rampMs, now) {
        param.cancelScheduledValues(now);
        if (!(rampMs > 0)) {
            param.setValueAtTime(target, now);
            return;
        }
        param.setValueAtTime(param.value, now);
        param.linearRampToValueAtTime(target, now + rampMs / 1000);
    }

    static makeNoise(context, noiseMs = AUDIO_DEFAULTS.synthesis.noiseMs) {
        const BUFFER = context.createBuffer(1, Math.round((context.sampleRate * noiseMs) / 1000), context.sampleRate),
            DATA = BUFFER.getChannelData(0);
        let seed = 213341;
        for (let i = 0; i < DATA.length; i++) {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
            DATA[i] = seed / 2147483648 - 1;
        }
        return BUFFER;
    }

    static createMix(context, destination, config = AUDIO_DEFAULTS) {
        const COMPRESSOR = context.createDynamicsCompressor(),
            MASTER = context.createGain();
        for (const KEY of ['threshold', 'knee', 'ratio']) {
            COMPRESSOR[KEY].value = config.compressor[KEY];
        }
        COMPRESSOR.attack.value = config.compressor.attackMs / 1000;
        COMPRESSOR.release.value = config.compressor.releaseMs / 1000;
        MASTER.gain.value = config.headroom * config.volume;
        COMPRESSOR.connect(MASTER);
        MASTER.connect(destination);
        return {
            input: COMPRESSOR,
            master: MASTER,
            compressor: COMPRESSOR,
        };
    }

    /**
     * The voice a new one replaces: lowest priority, then the oldest start, then the first in voice order, which is the first
     * element the former stable sort gave. `category` null considers every voice.
     */
    static lowestVoice(voices, category) {
        let low = null;
        for (const VOICE of voices) {
            if (category !== null && VOICE.category !== category) {
                continue;
            }
            if (
                !low ||
                VOICE.priority - low.priority < 0 ||
                (VOICE.priority === low.priority && VOICE.at - low.at < 0)
            ) {
                low = VOICE;
            }
        }
        return low;
    }
}
const MAKE_NOISE = AudioSynthesis.makeNoise;
const CREATE_MIX = AudioSynthesis.createMix;
export { MAKE_NOISE as makeNoise, CREATE_MIX as createMix };
/** Independent event-driven Web Audio resource owner. All public durations are ms. */
const AUDIO_DEFAULTS = {
    volume: 0.7,
    headroom: 0.24,
    maxVoices: 12,
    rampMs: 8,
    settings: null,
    onSaveError: null,
    synthesis: {
        attackMs: 4,
        releaseTailMs: 6,
        sourceTailMs: 10,
        noiseMs: 1000,
        minGain: 0.0001,
        minHz: 20,
    },
    compressor: {
        threshold: -18,
        knee: 12,
        ratio: 6,
        attackMs: 3,
        releaseMs: 120,
    },
    categories: {
        sfx: {
            volume: 1,
            max: 12,
            gapMs: 0,
            priority: 0,
        },
    },
    sounds: {},
    beds: {},
};
export { AUDIO_DEFAULTS as audioDefaults };

const BED_FILTERS = ['lowpass', 'bandpass', 'highpass'];
// Per-layer leveler for music/long loops: threshold dB -100..0, ratio 1..20, optional knee 0..40, attackMs/releaseMs 0..1000.
const EQ_TYPES = ['lowshelf', 'highshelf', 'peaking', 'notch'];

const MAX_DETUNE_CENTS = 2400;

// Same graph builder is used in live playback and OfflineAudioContext verification.
export function renderSound(context, destination, recipe, buffer, ...args) {
    return new SoundVoice().open(context, destination, recipe, buffer, ...args);
}
class SoundVoice {
    #context;
    #onEnded;
    #voices;
    #panner;
    #remaining;
    #finished;
    open(
        context,
        destination,
        recipe,
        buffer,
        {
            at = context.currentTime,
            scale = 1,
            onEnded = () => {},
            buffers = new Map(),
            synthesis = AUDIO_DEFAULTS.synthesis,
            pan = 0,
            detune = 0,
        } = {},
    ) {
        this.#context = context;
        this.#onEnded = onEnded;

        AudioSynthesis.validateRecipe(recipe);
        for (const LAYER of recipe.layers) {
            if (LAYER.kind === 'buffer' && !buffers.has(LAYER.bufferId)) {
                throw new Error('AudioBuffer not registered: ' + LAYER.bufferId);
            }
        }
        this.#voices = [];
        const PAN = AudioSynthesis.clampPan(pan);
        const CENTS = AudioSynthesis.clampDetune(detune);
        // One panner per one-shot; a centered voice skips the node entirely.
        this.#panner = null;
        if (PAN !== 0 && typeof this.#context.createStereoPanner === 'function') {
            this.#panner = this.#context.createStereoPanner();
            this.#panner.pan.value = PAN;
            this.#panner.connect(destination);
        }
        const OUTPUT = this.#panner ?? destination;
        this.#remaining = recipe.layers.length;
        this.#finished = false;

        for (const LAYER of recipe.layers) {
            const START = at + (LAYER.delay || 0) / 1000,
                DURATION = LAYER.ms / 1000,
                GAIN = this.#context.createGain();
            let source;
            let filter;
            if (LAYER.kind === 'buffer') {
                source = this.#context.createBufferSource();
                source.buffer = buffers.get(LAYER.bufferId);
                source.detune.value = CENTS;
                source.connect(GAIN);
            } else if (LAYER.kind === 'noise') {
                source = this.#context.createBufferSource();
                source.buffer = buffer;
                source.loop = DURATION > buffer.duration;
                filter = this.#context.createBiquadFilter();
                filter.type = 'lowpass';
                // Noise has no pitch; detune moves the cutoff so the tone color shifts with it.
                filter.frequency.value = LAYER.hz * 2 ** (CENTS / 1200);
                source.connect(filter);
                filter.connect(GAIN);
            } else {
                source = this.#context.createOscillator();
                source.type = LAYER.type;
                source.detune.value = CENTS;
                source.frequency.setValueAtTime(LAYER.hz, START);
                source.frequency.exponentialRampToValueAtTime(Math.max(synthesis.minHz, LAYER.end), START + DURATION);
                source.connect(GAIN);
            }
            GAIN.gain.setValueAtTime(0, START);
            GAIN.gain.linearRampToValueAtTime(LAYER.gain * scale, START + synthesis.attackMs / 1000);
            GAIN.gain.exponentialRampToValueAtTime(synthesis.minGain, START + DURATION);
            GAIN.gain.linearRampToValueAtTime(0, START + DURATION + synthesis.releaseTailMs / 1000);
            GAIN.connect(OUTPUT);
            source.onended = () => {
                source.disconnect();
                filter?.disconnect();
                GAIN.disconnect();
                this.#finish();
            };
            source.start(START);
            source.stop(START + DURATION + synthesis.sourceTailMs / 1000);
            this.#voices.push({
                source,
                gain: GAIN,
            });
        }
        return {
            stop: this.#stop,
        };
    }
    #finish() {
        if (--this.#remaining === 0 && !this.#finished) {
            this.#finished = true;
            this.#panner?.disconnect();
            (0, this.#onEnded)();
        }
    }
    #stop = () => {
        for (const VOICE of this.#voices) {
            try {
                VOICE.gain.gain.cancelScheduledValues(this.#context.currentTime);
                VOICE.gain.gain.setTargetAtTime(0, this.#context.currentTime, 0.004);
                VOICE.source.stop(this.#context.currentTime);
            } catch {
                // A source may already have stopped; continue stopping the remaining voices.
            }
        }
    };
}

// Same graph builder is used in live playback and OfflineAudioContext verification.
// A bed is a looping synthesized ambience: noise -> lowpass -> (optional LFO tremolo) -> swell -> level.
export function renderBed(context, destination, recipe, buffer, ...args) {
    return new AudioBed().open(context, destination, recipe, buffer, ...args);
}
class AudioBed {
    #context;
    #level;
    #swell;
    #sources;
    #amount;
    #factor;
    #stopped;
    open(
        context,
        destination,
        recipe,
        buffer,
        { at = context.currentTime, scale = 1, level = 1, fadeMs = 0, buffers = new Map(), onEnded = () => {} } = {},
    ) {
        this.#context = context;

        AudioSynthesis.validateBed(recipe);
        for (const LAYER of recipe.layers) {
            if (LAYER.kind === 'buffer' && !buffers.has(LAYER.bufferId)) {
                throw new Error('AudioBuffer not registered: ' + LAYER.bufferId);
            }
        }
        this.#level = this.#context.createGain();
        this.#swell = this.#context.createGain();
        const NODES = [this.#level, this.#swell];
        this.#sources = [];
        this.#amount = Math.max(0, Math.min(1, level));
        this.#factor = scale;
        this.#stopped = false;
        this.#swell.gain.value = 1;
        this.#swell.connect(this.#level);
        this.#level.connect(destination);
        this.#level.gain.setValueAtTime(0, at);
        this.#level.gain.linearRampToValueAtTime(this.#amount * this.#factor, at + Math.max(fadeMs, 1) / 1000);
        for (const LAYER of recipe.layers) {
            // A noise layer always has a filter; a buffer layer (music, loops) has one only when a type is given.
            const SOURCE = this.#context.createBufferSource(),
                FILTER = LAYER.kind === 'noise' || LAYER.type !== undefined ? this.#context.createBiquadFilter() : null,
                SAMPLE = LAYER.kind === 'buffer' ? buffers.get(LAYER.bufferId) : buffer,
                GAIN = this.#context.createGain(),
                LFOS = LAYER.lfos ?? [],
                DEPTH = LFOS.reduce((sum, lfo) => sum + lfo.depth, 0),
                PAN = AudioSynthesis.clampPan(LAYER.pan ?? 0);
            SOURCE.buffer = SAMPLE;
            SOURCE.loop = true;
            if (FILTER) {
                FILTER.type = LAYER.type ?? 'lowpass';
                FILTER.frequency.value = LAYER.hz;
                if (LAYER.q !== undefined) {
                    FILTER.Q.value = LAYER.q;
                }
            }
            // Gain swings between gain*(1-sum of depths) and gain: each LFO adds +-gain*depth/2 around gain*(1-sum/2).
            GAIN.gain.value = LAYER.gain * (1 - DEPTH / 2);
            // source -> [low cut] -> [eq bands] -> [filter] -> [compressor] -> gain. The low cut (2nd-order highpass) removes rumble that small speakers
            // cannot play and that only distorts them (and drives the master compressor).
            // The filter is the layer's own type/hz/q. The compressor levels a layer whose loudness swings (music), so quiet
            // passages stay audible and loud ones stop jumping out; WebAudio compressors add automatic makeup gain, so re-check the level.
            let tail = SOURCE;
            if (LAYER.lowCutHz !== undefined) {
                const LOW_CUT = this.#context.createBiquadFilter();
                LOW_CUT.type = 'highpass';
                LOW_CUT.frequency.value = LAYER.lowCutHz;
                tail.connect(LOW_CUT);
                tail = LOW_CUT;
                NODES.push(LOW_CUT);
            }
            for (const BAND of LAYER.eq ?? []) {
                const EQ_FILTER = this.#context.createBiquadFilter();
                EQ_FILTER.type = BAND.type;
                EQ_FILTER.frequency.value = BAND.hz;
                if (BAND.gainDb !== undefined) {
                    EQ_FILTER.gain.value = BAND.gainDb;
                }
                EQ_FILTER.Q.value = BAND.q ?? (BAND.type === 'peaking' || BAND.type === 'notch' ? 1 : 0.7071);
                tail.connect(EQ_FILTER);
                tail = EQ_FILTER;
                NODES.push(EQ_FILTER);
            }
            if (FILTER) {
                tail.connect(FILTER);
                tail = FILTER;
                NODES.push(FILTER);
            }
            if (LAYER.compressor) {
                const COMPRESSOR = this.#context.createDynamicsCompressor();
                COMPRESSOR.threshold.value = LAYER.compressor.threshold;
                COMPRESSOR.ratio.value = LAYER.compressor.ratio;
                COMPRESSOR.knee.value = LAYER.compressor.knee ?? 10;
                COMPRESSOR.attack.value = (LAYER.compressor.attackMs ?? 20) / 1000;
                COMPRESSOR.release.value = (LAYER.compressor.releaseMs ?? 250) / 1000;
                tail.connect(COMPRESSOR);
                tail = COMPRESSOR;
                NODES.push(COMPRESSOR);
            }
            tail.connect(GAIN);
            NODES.push(GAIN);
            if (PAN !== 0 && typeof this.#context.createStereoPanner === 'function') {
                const PANNER = this.#context.createStereoPanner();
                PANNER.pan.value = PAN;
                GAIN.connect(PANNER);
                PANNER.connect(this.#swell);
                NODES.push(PANNER);
            } else {
                GAIN.connect(this.#swell);
            }
            // Layers sharing one noise buffer start at different points so they are not copies of each other.
            SOURCE.start(at, ((LAYER.offsetMs ?? 0) / 1000) % SAMPLE.duration);
            this.#sources.push(SOURCE);
            for (const LFO_SPEC of LFOS) {
                if (LFO_SPEC.depth <= 0) {
                    continue;
                }
                const LFO = this.#context.createOscillator(),
                    LFO_GAIN = this.#context.createGain();
                LFO.type = 'sine';
                LFO.frequency.value = LFO_SPEC.hz;
                LFO_GAIN.gain.value = (LAYER.gain * LFO_SPEC.depth) / 2;
                LFO.connect(LFO_GAIN);
                LFO_GAIN.connect(GAIN.gain);
                LFO.start(at);
                this.#sources.push(LFO);
                NODES.push(LFO_GAIN);
            }
        }
        let remaining = this.#sources.length;
        for (const SOURCE of this.#sources) {
            SOURCE.onended = () => {
                SOURCE.disconnect();
                if (--remaining === 0) {
                    for (const NODE of NODES) {
                        NODE.disconnect();
                    }
                    onEnded();
                }
            };
        }
        return {
            /** Target level 0..1 (times the category volume), reached in rampMs. */
            setLevel: this.#setLevel,
            /** Raises the bed by boost (1 = twice as loud) over attackMs and settles back over releaseMs. */
            swell: this.#swellAction,
            /** The category volume changed: keep the requested level but rescale. */
            setScale: this.#setScale,
            stop: this.#stop,
        };
    }
    #setLevel = (value, rampMs = 0) => {
        if (this.#stopped || !Number.isFinite(value)) {
            return;
        }
        this.#amount = Math.max(0, Math.min(1, value));
        AudioSynthesis.rampParam(this.#level.gain, this.#amount * this.#factor, rampMs, this.#context.currentTime);
    };
    #swellAction = (boost = 1, attackMs = 100, releaseMs = 800) => {
        if (
            this.#stopped ||
            !Number.isFinite(boost) ||
            boost <= 0 ||
            !Number.isFinite(attackMs) ||
            !Number.isFinite(releaseMs)
        ) {
            return;
        }
        const NOW = this.#context.currentTime,
            ATTACK = Math.max(attackMs, 1) / 1000,
            RELEASE = Math.max(releaseMs, 1) / 1000;
        this.#swell.gain.cancelScheduledValues(NOW);
        this.#swell.gain.setValueAtTime(this.#swell.gain.value, NOW);
        this.#swell.gain.linearRampToValueAtTime(1 + boost, NOW + ATTACK);
        this.#swell.gain.linearRampToValueAtTime(1, NOW + ATTACK + RELEASE);
    };
    #setScale = (value) => {
        this.#factor = value;
        if (!this.#stopped) {
            AudioSynthesis.rampParam(this.#level.gain, this.#amount * this.#factor, 30, this.#context.currentTime);
        }
    };
    #stop = (fadeMs = 0) => {
        if (this.#stopped) {
            return;
        }
        this.#stopped = true;
        const NOW = this.#context.currentTime,
            FADE = Number.isFinite(fadeMs) && fadeMs > 0 ? fadeMs / 1000 : 0.01;
        AudioSynthesis.rampParam(this.#level.gain, 0, FADE * 1000, NOW);
        for (const SOURCE of this.#sources) {
            try {
                SOURCE.stop(NOW + FADE + 0.02);
            } catch {
                // A source may already have stopped; continue stopping the rest.
            }
        }
    };
}

/** Sound recipes/categories are caller-owned; this player owns only audio resources and budgets. */
/**
 * Options for `createSave` holding this player's volume, mute and category volumes:
 * `createSave({ ...audioSettings(config), adapter })`. Defaults come from `config`.
 */
export function audioSettings(...args) {
    return new AudioSettings().open(...args);
}
class AudioSettings {
    #config;
    #categories;
    open(config = AUDIO_DEFAULTS) {
        this.#config = config;

        this.#categories = this.#config.categories ?? AUDIO_DEFAULTS.categories;

        return {
            key: 'audio-settings',
            version: 1,
            create: this.#create,
            validate: this.#validate,
        };
    }
    #unit(value) {
        return Number.isFinite(value) && value >= 0 && value <= 1;
    }
    #create = () => ({
        volume: this.#config.volume ?? AUDIO_DEFAULTS.volume,
        muted: false,
        categories: Object.fromEntries(
            Object.entries(this.#categories).map(([name, category]) => [name, category.volume]),
        ),
    });
    #validate = (data) => {
        if (
            !this.#unit(data.volume) ||
            typeof data.muted !== 'boolean' ||
            !data.categories ||
            typeof data.categories !== 'object' ||
            Object.keys(data.categories).some((name) => !(name in this.#categories)) ||
            Object.keys(this.#categories).some((name) => !this.#unit(data.categories[name]))
        ) {
            throw new TypeError('audio settings must hold volume, muted and every category volume in 0..1');
        }
    };
}

export class AudioPlayer {
    constructor(config = AUDIO_DEFAULTS) {
        config = {
            ...AUDIO_DEFAULTS,
            ...config,
            compressor: {
                ...AUDIO_DEFAULTS.compressor,
                ...config.compressor,
            },
            synthesis: {
                ...AUDIO_DEFAULTS.synthesis,
                ...config.synthesis,
            },
        };
        this.config = config;
        if (!Number.isSafeInteger(config.maxVoices) || config.maxVoices < 1 || config.maxVoices > 64) {
            throw new RangeError('maxVoices must be 1..64');
        }
        for (const C of Object.values(config.categories)) {
            if (
                !Number.isFinite(C.volume) ||
                C.volume < 0 ||
                C.volume > 1 ||
                !Number.isSafeInteger(C.max) ||
                C.max < 1 ||
                !Number.isFinite(C.gapMs) ||
                C.gapMs < 0 ||
                !Number.isFinite(C.priority)
            ) {
                throw new RangeError('valid category volume/budget/gap/priority required');
            }
        }
        for (const RECIPE of Object.values(config.sounds)) {
            AudioSynthesis.validateRecipe(RECIPE);
            if (!config.categories[RECIPE.category]) {
                throw new Error('unknown sound category');
            }
        }
        for (const BED of Object.values(config.beds)) {
            AudioSynthesis.validateBed(BED);
            if (!config.categories[BED.category]) {
                throw new Error('unknown bed category');
            }
        }
        this.disposed = false;
        this.beds = new Map();
        this.buffers = new Map();
        this.categoryVolumes = new Map(Object.entries(config.categories).map(([name, c]) => [name, c.volume]));
        this.context = null;
        this.mix = null;
        this.noise = null;
        this.analyser = null;
        this.volume = config.volume;
        this.muted = false;
        this.voices = new Set();
        this.lastCategory = new Map();
        this.metrics = {
            played: 0,
            dropped: 0,
            blocked: 0,
            maxObserved: 0,
            bySound: {},
        };
        if (config.settings !== null) {
            if (!config.settings?.data || typeof config.settings.update !== 'function') {
                throw new TypeError('settings must be a loaded save from createSave(audioSettings(config))');
            }
            if (typeof config.onSaveError !== 'function') {
                throw new TypeError('onSaveError is required with settings');
            }
            const DATA = config.settings.data;
            this.volume = DATA.volume;
            this.muted = DATA.muted;
            for (const [NAME, VALUE] of Object.entries(DATA.categories)) {
                this.categoryVolumes.set(NAME, VALUE);
            }
        }
        this.onGesture = () => {
            if (!globalThis.document?.hidden) {
                void this.unlock();
            }
        };
        this.onHidden = () => {
            if (globalThis.document?.hidden) {
                this.stopAll();
                void this.context?.suspend().catch(() => {});
            }
        };
        globalThis.document?.addEventListener('pointerdown', this.onGesture, {
            capture: true,
        });
        globalThis.document?.addEventListener('keydown', this.onGesture, {
            capture: true,
        });
        globalThis.document?.addEventListener('visibilitychange', this.onHidden);
    }
    async unlock() {
        if (this.disposed) {
            return false;
        }
        try {
            if (!this.context) {
                const AUDIO = globalThis.AudioContext || globalThis.webkitAudioContext;
                if (!AUDIO) {
                    return false;
                }
                this.context = new AUDIO({
                    latencyHint: 'interactive',
                });
                this.analyser = this.context.createAnalyser();
                this.analyser.fftSize = 512;
                this.mix = AudioSynthesis.createMix(this.context, this.analyser, this.config);
                this.analyser.connect(this.context.destination);
                this.noise = AudioSynthesis.makeNoise(this.context, this.config.synthesis.noiseMs);
                this.applyVolume();
                this.context.onstatechange = () => {
                    if (this.context.state !== 'running') {
                        this.stopAll();
                    }
                };
            }
            if (globalThis.document?.hidden) {
                return false;
            }
            if (this.context.state !== 'running') {
                await this.context.resume();
            }
            return this.context.state === 'running';
        } catch (error) {
            this.metrics.blocked++;
            this.lastError = String(error.message || error);
            return false;
        }
    }
    applyVolume() {
        if (!this.mix) {
            return;
        }
        const NOW = this.context.currentTime;
        this.mix.master.gain.cancelScheduledValues(NOW);
        this.mix.master.gain.setTargetAtTime(
            this.muted ? 0 : this.volume * this.config.headroom,
            NOW,
            this.config.rampMs / 1000,
        );
    }
    /** Writes volume, mute and category volumes to `config.settings`. Failures go to `config.onSaveError`. */
    save() {
        const SETTINGS = this.config.settings;
        if (SETTINGS === null) {
            return Promise.resolve();
        }
        const NEXT = { volume: this.volume, muted: this.muted, categories: Object.fromEntries(this.categoryVolumes) };
        return SETTINGS.update((draft) => {
            if (
                draft.volume === NEXT.volume &&
                draft.muted === NEXT.muted &&
                Object.entries(NEXT.categories).every(([name, value]) => draft.categories[name] === value)
            ) {
                return false;
            }
            Object.assign(draft, NEXT);
        }).catch((error) => this.config.onSaveError(error));
    }
    /** Registers caller-owned reusable decoded data; no fetch/decode or gameplay history. */
    setBuffer(id, buffer) {
        if (typeof id !== 'string' || !id || typeof buffer?.getChannelData !== 'function') {
            throw new TypeError('AudioBuffer and string ID required');
        }
        this.buffers.set(id, buffer);
    }
    setCategoryVolume(name, value) {
        if (!this.categoryVolumes.has(name) || !Number.isFinite(value)) {
            return false;
        }
        this.categoryVolumes.set(name, Math.max(0, Math.min(1, value)));
        for (const BED of this.beds.values()) {
            if (BED.category === name) {
                BED.handle.setScale(this.categoryVolumes.get(name));
            }
        }
        this.save();
        return true;
    }
    setVolume(value) {
        if (!Number.isFinite(value)) {
            return;
        }
        this.volume = Math.max(0, Math.min(1, value));
        this.applyVolume();
        this.save();
    }
    setMuted(value) {
        this.muted = !!value;
        this.applyVolume();
        if (this.muted) {
            this.stopAll();
        }
        this.save();
    }
    stopAll() {
        for (const VOICE of this.voices) {
            VOICE.handle.stop();
        }
        this.voices.clear();
        this.lastCategory.clear();
    }
    play(id, strength = 1) {
        return !!this.start(id, strength);
    }
    /**
     * Returns a stoppable voice or null; blocked/muted events are dropped, never queued.
     * options: pan -1..1 (left..right), detune in cents (the caller owns any randomness), onEnded().
     */
    start(id, strength = 1, options = {}) {
        if (typeof options !== 'object' || options === null) {
            throw new TypeError('start options must be an object: { pan?, detune?, onEnded? }');
        }
        const { pan: PAN = 0, detune: DETUNE = 0, onEnded: ON_ENDED = () => {} } = options;
        if (this.disposed || !Number.isFinite(strength) || strength <= 0) {
            return null;
        }
        if (this.muted || this.volume <= 0) {
            return null;
        }
        if (!this.context || this.context.state !== 'running' || globalThis.document?.hidden) {
            this.metrics.blocked++;
            return null;
        }
        const RECIPE = this.config.sounds[id];
        if (!RECIPE) {
            return null;
        }
        const CATEGORY = this.config.categories[RECIPE.category],
            PRIORITY = RECIPE.priority ?? CATEGORY.priority,
            NOW = this.context.currentTime * 1000;
        if (NOW - (this.lastCategory.get(RECIPE.category) ?? -Infinity) < (RECIPE.gapMs ?? CATEGORY.gapMs)) {
            this.metrics.dropped++;
            return null;
        }
        if (this.categoryVolumes.get(RECIPE.category) <= 0) {
            return null;
        }
        let groupSize = 0;
        for (const VOICE of this.voices) {
            if (VOICE.category === RECIPE.category) {
                groupSize++;
            }
        }
        if (groupSize >= CATEGORY.max) {
            const LOW = AudioSynthesis.lowestVoice(this.voices, RECIPE.category);
            if (LOW.priority >= PRIORITY) {
                this.metrics.dropped++;
                return null;
            }
            LOW.handle.stop();
            this.voices.delete(LOW);
        }
        if (this.voices.size >= this.config.maxVoices) {
            const LOW = AudioSynthesis.lowestVoice(this.voices, null);
            if (LOW.priority >= PRIORITY) {
                this.metrics.dropped++;
                return null;
            }
            LOW.handle.stop();
            this.voices.delete(LOW);
        }
        const VOICE = {
            category: RECIPE.category,
            priority: PRIORITY,
            at: NOW,
            handle: null,
        };
        VOICE.handle = renderSound(this.context, this.mix.input, RECIPE, this.noise, {
            scale: this.categoryVolumes.get(RECIPE.category) * Math.max(0, Math.min(1, strength)),
            buffers: this.buffers,
            synthesis: this.config.synthesis,
            pan: PAN,
            detune: DETUNE,
            onEnded: () => {
                this.voices.delete(VOICE);
                ON_ENDED();
            },
        });
        this.voices.add(VOICE);
        this.lastCategory.set(RECIPE.category, NOW);
        this.metrics.played++;
        this.metrics.bySound[id] = (this.metrics.bySound[id] || 0) + 1;
        this.metrics.maxObserved = Math.max(this.metrics.maxObserved, this.voices.size);
        return VOICE.handle;
    }
    /**
     * Starts a looping synthesized ambience (config.beds) and returns { setLevel, swell, stop }, or null when
     * the context is locked/hidden, the id is unknown, or the category is silent. Calling it again for a running
     * bed returns the same handle. A bed is not a one-shot voice: it ignores maxVoices, survives stopAll() and
     * mute (the master gain silences it), pauses while the context is suspended and ends on stop()/dispose().
     * Locked contexts drop the request like one-shots do, so start beds after `await unlock()`.
     */
    startBed(id, { level = 1, fadeMs = 400 } = {}) {
        if (this.disposed) {
            return null;
        }
        const RUNNING = this.beds.get(id);
        if (RUNNING) {
            return RUNNING.handle;
        }
        if (!this.context || this.context.state !== 'running' || globalThis.document?.hidden) {
            this.metrics.blocked++;
            return null;
        }
        const RECIPE = this.config.beds[id];
        if (!RECIPE || this.categoryVolumes.get(RECIPE.category) <= 0) {
            return null;
        }
        const BED = { category: RECIPE.category, handle: null };
        BED.handle = renderBed(this.context, this.mix.input, RECIPE, this.noise, {
            buffers: this.buffers,
            scale: this.categoryVolumes.get(RECIPE.category),
            level,
            fadeMs,
            onEnded: () => {
                if (this.beds.get(id) === BED) {
                    this.beds.delete(id);
                }
            },
        });
        const STOP = BED.handle.stop;
        BED.handle.stop = (stopFadeMs) => {
            this.beds.delete(id);
            STOP(stopFadeMs);
        };
        this.beds.set(id, BED);
        return BED.handle;
    }
    /** Connect to PresentationEventQueue's confirmed SFX policy; no second journal. */
    createAdapter({ onEnded } = {}) {
        if (typeof onEnded !== 'function') {
            throw new TypeError('onEnded must release the presentation journal event');
        }
        return {
            reversible: false,
            start: (event) => {
                if (event.policy && event.policy !== 'confirmed') {
                    throw new Error('one-shot SFX requires confirmed policy');
                }
                let stopped = false;
                const HANDLE = this.start(event.payload?.soundId, event.payload?.strength ?? 1, {
                    pan: event.payload?.pan,
                    detune: event.payload?.detune,
                    onEnded: () => {
                        if (!stopped) {
                            onEnded(event);
                        }
                    },
                });
                if (!HANDLE) {
                    queueMicrotask(() => {
                        if (!stopped) {
                            onEnded(event);
                        }
                    });
                }
                return {
                    stop() {
                        stopped = true;
                        HANDLE?.stop();
                    },
                };
            },
            stop: (handle) => handle?.stop(),
        };
    }
    meter() {
        if (!this.analyser) {
            return {
                peak: 0,
                rms: 0,
            };
        }
        // One reused sample buffer, replaced only when the analyser's size changes.
        if (this.meterValues?.length !== this.analyser.fftSize) {
            this.meterValues = new Float32Array(this.analyser.fftSize);
        }
        const VALUES = this.meterValues;
        this.analyser.getFloatTimeDomainData(VALUES);
        let peak = 0;
        let sum = 0;
        for (let i = 0; i < VALUES.length; i++) {
            const VALUE = VALUES[i];
            peak = Math.max(peak, Math.abs(VALUE));
            sum += VALUE * VALUE;
        }
        return {
            peak,
            rms: Math.sqrt(sum / VALUES.length),
        };
    }
    snapshot() {
        return {
            state: this.disposed ? 'disposed' : this.context?.state || 'locked',
            volume: this.volume,
            muted: this.muted,
            voices: this.voices.size,
            beds: [...this.beds.keys()],
            categoryVolumes: Object.fromEntries(this.categoryVolumes),
            lastError: this.lastError || null,
            ...this.metrics,
            bySound: {
                ...this.metrics.bySound,
            },
        };
    }
    dispose() {
        if (this.disposed) {
            return;
        }
        this.disposed = true;
        for (const BED of [...this.beds.values()]) {
            BED.handle.stop(0);
        }
        globalThis.document?.removeEventListener('pointerdown', this.onGesture, true);
        globalThis.document?.removeEventListener('keydown', this.onGesture, true);
        globalThis.document?.removeEventListener('visibilitychange', this.onHidden);
        this.stopAll();
        this.buffers.clear();
        this.noise = null;
        this.analyser?.disconnect();
        this.mix?.master.disconnect();
        this.mix?.compressor.disconnect();
        return this.context?.close().catch(() => {});
    }
}
