function createMountHandle(setActive, dispose, presented, ...args) {
    return new MountHandle().open(setActive, dispose, presented, ...args);
}
class MountHandle {
    #setActive;
    #dispose;
    #presented;
    open(setActive, dispose, presented) {
        this.#setActive = setActive;
        this.#dispose = dispose;
        this.#presented = presented;

        return {
            ready: null,
            presented: this.#presented,
            setActive: this.#setActiveAction,
            dispose: this.#disposeAction,
        };
    }
    #setActiveAction = (active) => {
        if (typeof active !== 'boolean') {
            throw new TypeError('scenario surface active');
        }
        (0, this.#setActive)?.(active);
    };
    #disposeAction = () => {
        const CLEANUP = this.#dispose;
        // Callers may keep a closed handle without keeping its mount scope.
        this.#setActive = this.#dispose = null;
        CLEANUP?.();
    };
}

function createPresentationSignal(onPresent, ...args) {
    return new PresentationSignal().open(onPresent, ...args);
}
class PresentationSignal {
    #onPresent;
    #resolve;
    #presented;
    open(onPresent) {
        this.#onPresent = onPresent;

        this.#presented = new Promise((resolvePresentation) => {
            this.#resolve = resolvePresentation;
        });
        return {
            presented: this.#presented,
            present: this.#present,
            finish: this.#finish,
        };
    }
    #present = () => (0, this.#onPresent)?.();
    #finish = (value) => {
        this.#onPresent = null;
        this.#resolve(value);
    };
}

/** Hosts one prepared display surface and a succession of isolated scenario runs. */
export function createScenarioSurface(...args) {
    return new ScenarioSurface().open(...args);
}
class ScenarioSurface {
    #createSurface;
    #prepare;
    #surface;
    #current;
    #disposed;
    open({ createSurface, prepare } = {}) {
        this.#createSurface = createSurface;
        this.#prepare = prepare;

        if (typeof this.#createSurface !== 'function' || typeof this.#prepare !== 'function') {
            throw new TypeError('scenario surface createSurface/prepare');
        }

        this.#disposed = false;

        return { mount: this.#mount, dispose: this.#dispose };
    }
    #mount = ({ container, scene, active = false } = {}) => {
        const OWNER = this;
        if (this.#disposed) {
            throw new Error('scenario surface is disposed');
        }
        if (!container || typeof container.append !== 'function' || typeof active !== 'boolean') {
            throw new TypeError('scenario surface container/active');
        }
        if (!this.#surface) {
            const CREATED = (0, this.#createSurface)();
            if (typeof CREATED?.element?.remove !== 'function') {
                throw new TypeError('scenario surface element');
            }
            if (!CREATED.element.style) {
                throw new TypeError('scenario surface element style');
            }
            this.#surface = CREATED;
        }

        const SURFACE = this.#surface;
        const CONTROLLER = new AbortController();
        const SIGNAL = CONTROLLER.signal;
        let run;
        let playing = false;
        let prepared = false;
        let firstFrame = false;
        let visibility;
        const PRESENTATION = createPresentationSignal(() => {
            firstFrame = true;
            reveal();
        });

        function restoreVisibility() {
            if (visibility) {
                SURFACE.element.style.setProperty('visibility', visibility.value, visibility.priority);
                visibility = null;
            }
        }

        function reveal() {
            if (!visibility || !firstFrame || !prepared || SIGNAL.aborted || OWNER.#current !== HANDLE) {
                return;
            }
            restoreVisibility();
            PRESENTATION.finish(true);
        }

        function sync() {
            if (!run || SIGNAL.aborted || playing === active) {
                return;
            }
            if (active) {
                run.play();
            } else {
                run.pause();
            }
            playing = active;
        }

        function setActive(nextActive) {
            active = nextActive;
            sync();
        }

        function disposeMount() {
            const RUN = run;
            run = null;
            const WAS_CURRENT = OWNER.#current === HANDLE;
            if (WAS_CURRENT) {
                OWNER.#current = null;
            }
            restoreVisibility();
            PRESENTATION.finish(false);
            CONTROLLER.abort();
            try {
                if (WAS_CURRENT && !OWNER.#current) {
                    SURFACE.element.remove();
                }
            } finally {
                RUN?.dispose?.();
            }
        }

        const HANDLE = createMountHandle(setActive, disposeMount, PRESENTATION.presented);
        const CANCELLED = new Promise((resolve) => {
            SIGNAL.addEventListener('abort', () => resolve(false), { once: true });
        });
        const PREPARED = Promise.resolve().then(async () => {
            if (SIGNAL.aborted) {
                return false;
            }
            const PREPARED_RUN = await (0, this.#prepare)({
                surface: SURFACE,
                scene,
                signal: SIGNAL,
                present: PRESENTATION.present,
            });
            if (SIGNAL.aborted) {
                PREPARED_RUN?.dispose?.();
                return false;
            }
            run = PREPARED_RUN;
            if (
                typeof run?.play !== 'function' ||
                typeof run.pause !== 'function' ||
                typeof run.dispose !== 'function'
            ) {
                throw new TypeError('scenario surface run play/pause/dispose');
            }
            sync();
            prepared = true;
            reveal();
            return !SIGNAL.aborted;
        });
        HANDLE.ready = Promise.race([PREPARED, CANCELLED]).catch((error) => {
            try {
                HANDLE.dispose();
            } catch {
                // Cleanup failures must not mask the original preparation error.
            }
            throw error;
        });
        const PREVIOUS = this.#current;
        // Aborting the previous mount can synchronously request another scene.
        this.#current = HANDLE;
        try {
            PREVIOUS?.dispose();
            if (!SIGNAL.aborted) {
                const STYLE = SURFACE.element.style;
                visibility = {
                    value: STYLE.getPropertyValue('visibility'),
                    priority: STYLE.getPropertyPriority('visibility'),
                };
                STYLE.setProperty('visibility', 'hidden', 'important');
                container.append(SURFACE.element);
            }
        } catch (error) {
            try {
                HANDLE.dispose();
            } catch {
                // Cleanup failures must not mask the original mount error.
            }
            throw error;
        }
        return HANDLE;
    };
    #dispose = () => {
        if (this.#disposed) {
            return;
        }
        this.#disposed = true;
        const SURFACE = this.#surface;
        this.#surface = this.#createSurface = this.#prepare = null;
        try {
            this.#current?.dispose();
        } finally {
            SURFACE?.dispose?.();
        }
    };
}
