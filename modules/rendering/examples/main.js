import { startAtlas } from './atlas.js';
import { startFace } from './face.js';
import { startMaterials } from './materials.js';
import { startPaint } from './paint.js';
import { startPbr } from './pbr.js';
import { startThreeKit } from './three-kit.js';
import { startVector } from './vector.js';
class RenderingMainSession {
    #tabs;
    #names;
    #examples;
    #current;
    start() {
        // One page, one tab per example. A tab starts its WebGL scene the first time it is shown, so a hidden tab costs nothing.
        this.#tabs = {
            vector: startVector,
            atlas: startAtlas,
            materials: startMaterials,
            pbr: startPbr,
            paint: startPaint,
            face: startFace,
            three: startThreeKit,
        };
        this.#names = Object.keys(this.#tabs);
        this.#examples = {};
        this.#current = null;

        for (const NAME of this.#names) {
            const BUTTON = document.querySelector(`#tab-${NAME}`);
            BUTTON.addEventListener('click', () => this.#select(NAME));
            BUTTON.addEventListener('keydown', (event) => {
                const STEP = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
                if (STEP) {
                    const NEXT =
                        this.#names[(this.#names.indexOf(NAME) + STEP + this.#names.length) % this.#names.length];
                    this.#select(NEXT);
                    document.querySelector(`#tab-${NEXT}`).focus();
                }
            });
        }
        window.addEventListener('hashchange', () => {
            const NAME = location.hash.slice(1);
            if (this.#names.includes(NAME) && NAME !== this.#current) {
                this.#select(NAME);
            }
        });
        window.renderingExamples = this.#examples;
        window.addEventListener(
            'pagehide',
            () => {
                for (const EXAMPLE of Object.values(this.#examples)) {
                    EXAMPLE.dispose();
                }
            },
            { once: true },
        );
        this.#select(this.#names.includes(location.hash.slice(1)) ? location.hash.slice(1) : 'vector');

        return;
    }
    #select(name) {
        if (!this.#names.includes(name)) {
            throw new RangeError(`unknown example tab: ${name}`);
        }
        if (this.#current && this.#current !== name) {
            this.#examples[this.#current]?.pause?.();
        }
        for (const TAB of this.#names) {
            const SELECTED = TAB === name;
            document.querySelector(`#panel-${TAB}`).hidden = !SELECTED;
            const BUTTON = document.querySelector(`#tab-${TAB}`);
            BUTTON.setAttribute('aria-selected', String(SELECTED));
            BUTTON.tabIndex = SELECTED ? 0 : -1;
        }
        this.#examples[name] ??= this.#tabs[name](
            document.querySelector(`#canvas-${name}`),
            document.querySelector(`#stats-${name}`),
        );
        this.#examples[name].resume?.();
        this.#current = name;
        history.replaceState(null, '', `#${name}`);
    }
}

new RenderingMainSession().start();
