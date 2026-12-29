/**
 * In-flow, read-only hints for a fixed set of actions. The game supplies a
 * context key and any pending action, never raw input or a prediction clock.
 * Null context shows only emptyText. Labels are text, never HTML.
 */
export class ActionHints {
    #root;
    #caption;
    #describe;
    #describeContext;
    #rows;
    #emptyText;
    #pendingText;
    #previous;
    #context;
    #pending;

    constructor({ root, caption, actions, describe, describeContext, emptyText = '', pendingText } = {}) {
        if (!root?.ownerDocument || typeof root.replaceChildren !== 'function') {
            throw new TypeError('ActionHints requires a DOM root');
        }
        if (caption != null && (!caption.replaceChildren || root.contains(caption) || caption.contains(root))) {
            throw new TypeError('caption must be a separate DOM element');
        }
        if (typeof describe !== 'function' || (caption != null && typeof describeContext !== 'function')) {
            throw new TypeError('provide a label function for each hint surface');
        }
        if (!Array.isArray(actions) || !actions.length) {
            throw new TypeError('actions must be a nonempty array');
        }
        const IDS = new Set();
        const DOC = root.ownerDocument;
        this.#rows = actions.map(({ id, key }) => {
            if (typeof id !== 'string' || !id || IDS.has(id) || typeof key !== 'string' || !key) {
                throw new TypeError('action id and key must be nonempty strings with unique ids');
            }
            IDS.add(id);
            const ROW = DOC.createElement('span');
            const KEY = DOC.createElement('b');
            KEY.textContent = key;
            const LABEL = DOC.createTextNode('');
            ROW.append(KEY, LABEL);
            return { id, key, row: ROW, label: LABEL };
        });
        this.#root = root;
        this.#caption = caption;
        this.#describe = describe;
        this.#describeContext = describeContext;
        this.#emptyText = ActionHints.#text(emptyText);
        this.#pendingText = ActionHints.#text(pendingText);
        this.#previous = { root: [...root.childNodes], caption: caption && [...caption.childNodes] };
        this.update(null);
    }

    static #text(value) {
        if (typeof value !== 'string') {
            throw new TypeError('hint text must be a string');
        }
        return value;
    }

    /** Equal context and pending keys skip both formatting and DOM writes. */
    update(context = null, pendingId = null) {
        if (!this.#root) {
            throw new Error('ActionHints disposed');
        }
        if (context === null) {
            pendingId = null;
        }
        if (this.#context === context && this.#pending === pendingId) {
            return;
        }
        if (pendingId !== null && !this.#rows.some(({ id }) => id === pendingId)) {
            throw new RangeError('unknown pending action');
        }
        // Resolve all user callbacks before mutating either surface.
        const CAPTION = this.#caption && ActionHints.#text(this.#describeContext(context));
        const LABELS =
            context === null
                ? null
                : this.#rows.map(({ id, key }) =>
                      pendingId === id ? this.#pendingText : ActionHints.#text(this.#describe(context, id, key)),
                  );
        if (this.#caption && this.#caption.textContent !== CAPTION) {
            this.#caption.textContent = CAPTION;
        }
        if (LABELS === null) {
            this.#root.textContent = this.#emptyText;
        } else {
            this.#rows.forEach(({ id, row, label }, i) => {
                if (label.data !== LABELS[i]) {
                    label.data = LABELS[i];
                }
                row.classList.toggle('pending', id === pendingId);
            });
            if (this.#context === null) {
                this.#root.replaceChildren(...this.#rows.map(({ row }) => row));
            }
        }
        this.#context = context;
        this.#pending = pendingId;
    }

    /** Restore the original child nodes (including listeners) exactly once. */
    dispose() {
        if (!this.#root) {
            return;
        }
        this.#root.replaceChildren(...this.#previous.root);
        if (this.#caption) {
            this.#caption.replaceChildren(...this.#previous.caption);
        }
        this.#root = this.#caption = this.#rows = this.#previous = null;
        this.#describe = this.#describeContext = this.#context = null;
    }
}
