/**
 * Server-owned readiness for a group that entered together. The caller schedules
 * start() using remainingMs. A stale timer cannot start a cancelled countdown.
 */
export function createReadyRoom(options, ...args) {
    return new ReadyRoom(options, ...args);
}
class ReadyRoom {
    #countdownMs;
    #now;
    #members;
    #ready;
    #deadlineMs;
    #started;
    constructor({ members, countdownMs = 3000, now = Date.now }) {
        this.#countdownMs = countdownMs;
        this.#now = now;

        if (!Array.isArray(members) || !members.length || members.some((id) => typeof id !== 'string' || !id.trim())) {
            throw new TypeError('Expected non-empty member IDs');
        }
        this.#members = new Set(members);
        if (this.#members.size !== members.length || this.#members.has(undefined)) {
            throw new TypeError('Expected unique member IDs');
        }
        if (!Number.isFinite(this.#countdownMs) || this.#countdownMs < 0 || typeof this.#now !== 'function') {
            throw new TypeError('Invalid readiness clock');
        }

        this.#ready = new Set();
        this.#deadlineMs = null;
        this.#started = false;

        this.toggle = this.#toggle;
        this.unready = this.#unready;
        this.leave = this.#leave;
        this.reset = this.#reset;
        this.snapshot = this.#snapshot;
        this.start = this.#start;
    }
    #refresh() {
        this.#deadlineMs =
            !this.#started && this.#members.size >= 2 && this.#ready.size === this.#members.size
                ? (0, this.#now)() + this.#countdownMs
                : null;
    }
    #unready = (id) => {
        if (this.#started || !this.#ready.delete(id)) {
            return false;
        }
        this.#deadlineMs = null;
        return true;
    };
    #toggle = (id) => {
        if (this.#started || !this.#members.has(id)) {
            return false;
        }
        if (this.#ready.has(id)) {
            return this.#unready(id);
        }
        this.#ready.add(id);
        this.#refresh();
        return true;
    };
    #leave = (id) => {
        if (!this.#members.delete(id)) {
            return false;
        }
        this.#ready.delete(id);
        this.#refresh();
        return true;
    };
    #reset = () => {
        this.#ready.clear();
        this.#started = false;
        this.#deadlineMs = null;
    };
    #snapshot = () => {
        return {
            members: [...this.#members],
            ready: [...this.#ready],
            remainingMs: this.#deadlineMs === null ? null : Math.max(0, this.#deadlineMs - (0, this.#now)()),
        };
    };
    #start = () => {
        if (this.#deadlineMs === null || !((0, this.#now)() >= this.#deadlineMs)) {
            return false;
        }
        this.#started = true;
        this.#deadlineMs = null;
        return true;
    };
}
