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

        return new ScenarioMount(this.#surface, this.#prepare, active).attach(container, scene, this);
    };

    replace(handle) {
        const PREVIOUS = this.#current;
        // Aborting the previous mount can synchronously request another scene.
        this.#current = handle;
        PREVIOUS?.dispose();
    }
    owns(handle) {
        return this.#current === handle;
    }
    get empty() {
        return this.#current === null;
    }
    release(handle) {
        if (!this.owns(handle)) {
            return false;
        }
        this.#current = null;
        return true;
    }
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

// Each attachment can outlive its successor while an asynchronous prepare settles.
class ScenarioMount {
    #controller = new AbortController();
    #surface;
    #prepare;
    #active;
    #host;
    #handle;
    #run;
    #playing = false;
    #prepared = false;
    #firstFrame = false;
    #visibility;
    #presentation = createPresentationSignal(() => {
        this.#firstFrame = true;
        this.#reveal();
    });

    constructor(surface, prepare, active) {
        this.#surface = surface;
        this.#prepare = prepare;
        this.#active = active;
    }

    #restoreVisibility() {
        if (this.#visibility) {
            this.#surface.element.style.setProperty('visibility', this.#visibility.value, this.#visibility.priority);
            this.#visibility = null;
        }
    }
    #reveal() {
        if (
            !this.#visibility ||
            !this.#firstFrame ||
            !this.#prepared ||
            this.#controller.signal.aborted ||
            !this.#host.owns(this.#handle)
        ) {
            return;
        }
        this.#restoreVisibility();
        this.#presentation.finish(true);
    }
    #sync() {
        if (!this.#run || this.#controller.signal.aborted || this.#playing === this.#active) {
            return;
        }
        if (this.#active) {
            this.#run.play();
        } else {
            this.#run.pause();
        }
        this.#playing = this.#active;
    }
    #setActive = (active) => {
        this.#active = active;
        this.#sync();
    };
    #dispose = () => {
        const RUN = this.#run;
        this.#run = null;
        const WAS_CURRENT = this.#host.release(this.#handle);
        this.#restoreVisibility();
        this.#presentation.finish(false);
        this.#controller.abort();
        try {
            if (WAS_CURRENT && this.#host.empty) {
                this.#surface.element.remove();
            }
        } finally {
            RUN?.dispose?.();
        }
    };
    attach(container, scene, host) {
        this.#host = host;
        const SIGNAL = this.#controller.signal;
        const SURFACE = this.#surface;
        const HANDLE = createMountHandle(this.#setActive, this.#dispose, this.#presentation.presented);
        this.#handle = HANDLE;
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
                present: this.#presentation.present,
            });
            if (SIGNAL.aborted) {
                PREPARED_RUN?.dispose?.();
                return false;
            }
            this.#run = PREPARED_RUN;
            if (
                typeof this.#run?.play !== 'function' ||
                typeof this.#run.pause !== 'function' ||
                typeof this.#run.dispose !== 'function'
            ) {
                throw new TypeError('scenario surface run play/pause/dispose');
            }
            this.#sync();
            this.#prepared = true;
            this.#reveal();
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
        try {
            host.replace(HANDLE);
            if (!SIGNAL.aborted) {
                const STYLE = SURFACE.element.style;
                this.#visibility = {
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
    }
}
