const PRIORITY_SLOTS = Object.freeze([2, 1, 2, 0, 2, 1, 2]);

/**
 * Creates a deterministic, manually-pumped scheduler for non-urgent synchronous work.
 * Call tick() once from the owning simulation tick. Work callbacks must honor maxUnits
 * and return after that bounded quantum; wall-clock measurements never affect selection.
 *
 * @param {object} options
 * @param {number} [options.unitsPerTick=24] Total caller-defined work units available in one tick.
 * @param {number} [options.quantumUnits=1] Maximum units one job may consume before yielding.
 * @param {() => number} [options.now=performance.now] Monotonic clock used only for diagnostics.
 */
export function createBudgetedScheduler(...args) {
    return new BudgetedScheduler().open(...args);
}
class BudgetedScheduler {
    #unitsPerTick;
    #quantumUnits;
    #now;
    #queues;
    #byKey;
    #byOwner;
    #deferredPromotions;
    #stepContext;
    #stats;
    #pendingHead;
    #pendingTail;
    #pendingCount;
    #activeCount;
    #queueCount;
    #nextSequence;
    #priorityCursor;
    #lastTickId;
    #lastClock;
    #sequenceCutoff;
    #eligibleRemaining;
    #ticking;
    #disposed;
    open(options = {}) {
        const OWNER = this;

        if (options === null || typeof options !== 'object' || Array.isArray(options)) {
            throw new TypeError('options must be an object');
        }
        const {
            unitsPerTick: UNITS_PER_TICK = 24,
            quantumUnits: QUANTUM_UNITS = 1,
            now: NOW = () => performance.now(),
        } = options;
        this.#unitsPerTick = UNITS_PER_TICK;
        this.#quantumUnits = QUANTUM_UNITS;
        this.#now = NOW;
        if (!Number.isSafeInteger(this.#unitsPerTick) || this.#unitsPerTick < 1) {
            throw new RangeError('unitsPerTick must be a positive safe integer');
        }
        if (
            !Number.isSafeInteger(this.#quantumUnits) ||
            this.#quantumUnits < 1 ||
            this.#quantumUnits > this.#unitsPerTick
        ) {
            throw new RangeError('quantumUnits must be a positive safe integer no greater than unitsPerTick');
        }
        if (typeof this.#now !== 'function') {
            throw new TypeError('now must be a function');
        }

        this.#queues = Array.from({ length: 3 }, () => ({ head: null, tail: null, count: 0 }));
        this.#byKey = new Map();
        this.#byOwner = new Map();
        this.#deferredPromotions = new Set();
        this.#stepContext = { tickId: 0, key: null, maxUnits: 0 };
        this.#stats = {
            ticks: 0,
            jobsQueued: 0,
            jobsMerged: 0,
            jobsCompleted: 0,
            jobsCancelled: 0,
            unitsProcessed: 0,
            waitedJobs: 0,
            waitingTicksTotal: 0,
            maxWaitTicks: 0,
            budgetExhaustions: 0,
            totalTickMs: 0,
            maxTickMs: 0,
            lastTickId: null,
            lastTickUnits: 0,
            lastTickCompleted: 0,
            lastTickWaitedJobs: 0,
            lastTickWaitingTicks: 0,
            lastTickMaxWaitTicks: 0,
            lastTickBudgetExhausted: false,
            lastTickMs: 0,
        };
        this.#pendingHead = null;
        this.#pendingTail = null;
        this.#pendingCount = 0;
        this.#activeCount = 0;
        this.#queueCount = 0;
        this.#nextSequence = 1;
        this.#priorityCursor = 0;
        this.#lastTickId = null;
        this.#lastClock = null;
        this.#sequenceCutoff = 0;
        this.#eligibleRemaining = 0;
        this.#ticking = false;
        this.#disposed = false;

        return {
            enqueue: this.#enqueue,
            cancel: this.#cancel,
            cancelOwner: this.#cancelOwner,
            tick: this.#tick,
            dispose: this.#dispose,
            get metrics() {
                const ACTIVE_BY_PRIORITY = OWNER.#queues.map((queue) => queue.count);
                return Object.freeze({
                    ticks: OWNER.#stats.ticks,
                    jobsQueued: OWNER.#stats.jobsQueued,
                    jobsMerged: OWNER.#stats.jobsMerged,
                    jobsCompleted: OWNER.#stats.jobsCompleted,
                    jobsCancelled: OWNER.#stats.jobsCancelled,
                    queueDepth: OWNER.#queueCount,
                    activeJobs: OWNER.#activeCount,
                    pendingJobs: OWNER.#pendingCount,
                    activeByPriority: Object.freeze(ACTIVE_BY_PRIORITY),
                    unitsProcessed: OWNER.#stats.unitsProcessed,
                    throughputUnitsPerTick: OWNER.#stats.ticks ? OWNER.#stats.unitsProcessed / OWNER.#stats.ticks : 0,
                    throughputUnitsPerSecond:
                        OWNER.#stats.totalTickMs > 0
                            ? (OWNER.#stats.unitsProcessed * 1000) / OWNER.#stats.totalTickMs
                            : 0,
                    waitedJobs: OWNER.#stats.waitedJobs,
                    waitingTicksTotal: OWNER.#stats.waitingTicksTotal,
                    averageWaitTicks: OWNER.#stats.waitedJobs
                        ? OWNER.#stats.waitingTicksTotal / OWNER.#stats.waitedJobs
                        : 0,
                    maxWaitTicks: OWNER.#stats.maxWaitTicks,
                    budgetExhaustions: OWNER.#stats.budgetExhaustions,
                    lastTickId: OWNER.#stats.lastTickId,
                    lastTickUnits: OWNER.#stats.lastTickUnits,
                    lastTickCompleted: OWNER.#stats.lastTickCompleted,
                    lastTickWaitedJobs: OWNER.#stats.lastTickWaitedJobs,
                    lastTickWaitingTicks: OWNER.#stats.lastTickWaitingTicks,
                    lastTickMaxWaitTicks: OWNER.#stats.lastTickMaxWaitTicks,
                    lastTickBudgetExhausted: OWNER.#stats.lastTickBudgetExhausted,
                    lastTickMs: OWNER.#stats.lastTickMs,
                    totalTickMs: OWNER.#stats.totalTickMs,
                    maxTickMs: OWNER.#stats.maxTickMs,
                });
            },
        };
    }
    #assertUsable() {
        if (this.#disposed) {
            throw new Error('budgeted scheduler disposed');
        }
    }
    #readClock() {
        const VALUE = this.#now();
        if (!Number.isFinite(VALUE) || (this.#lastClock !== null && VALUE < this.#lastClock)) {
            throw new RangeError('now() must return a finite monotonic timestamp');
        }
        this.#lastClock = VALUE;
        return VALUE;
    }
    #appendActive(job) {
        const QUEUE = this.#queues[job.priority];
        job.pending = false;
        job.previous = QUEUE.tail;
        job.next = null;
        if (QUEUE.tail) {
            QUEUE.tail.next = job;
        } else {
            QUEUE.head = job;
        }
        QUEUE.tail = job;
        QUEUE.count++;
        this.#activeCount++;
    }
    #removeActive(job) {
        const QUEUE = this.#queues[job.priority];
        if (job.previous) {
            job.previous.next = job.next;
        } else {
            QUEUE.head = job.next;
        }
        if (job.next) {
            job.next.previous = job.previous;
        } else {
            QUEUE.tail = job.previous;
        }
        job.previous = null;
        job.next = null;
        QUEUE.count--;
        this.#activeCount--;
    }
    #appendPending(job) {
        job.pending = true;
        job.previous = this.#pendingTail;
        job.next = null;
        if (this.#pendingTail) {
            this.#pendingTail.next = job;
        } else {
            this.#pendingHead = job;
        }
        this.#pendingTail = job;
        this.#pendingCount++;
    }
    #removePending(job) {
        if (job.previous) {
            job.previous.next = job.next;
        } else {
            this.#pendingHead = job.next;
        }
        if (job.next) {
            job.next.previous = job.previous;
        } else {
            this.#pendingTail = job.previous;
        }
        job.previous = null;
        job.next = null;
        this.#pendingCount--;
    }
    #addOwner(job) {
        if (job.owner === undefined) {
            return;
        }
        let ownerJobs = this.#byOwner.get(job.owner);
        if (!ownerJobs) {
            ownerJobs = new Set();
            this.#byOwner.set(job.owner, ownerJobs);
        }
        ownerJobs.add(job);
    }
    #removeOwner(job) {
        if (job.owner === undefined) {
            return;
        }
        const OWNER_JOBS = this.#byOwner.get(job.owner);
        if (!OWNER_JOBS) {
            return;
        }
        OWNER_JOBS.delete(job);
        if (OWNER_JOBS.size === 0) {
            this.#byOwner.delete(job.owner);
        }
    }
    #retire(job, reason) {
        if (!job.active) {
            return false;
        }
        if (job.pending) {
            this.#removePending(job);
        } else {
            this.#removeActive(job);
            if (this.#ticking && job.sequence <= this.#sequenceCutoff) {
                this.#eligibleRemaining--;
            }
        }
        job.active = false;
        this.#queueCount--;
        this.#byKey.delete(job.key);
        this.#removeOwner(job);
        this.#deferredPromotions.delete(job);
        if (reason === 'completed') {
            this.#stats.jobsCompleted++;
            this.#stats.lastTickCompleted++;
        } else {
            this.#stats.jobsCancelled++;
        }
        return true;
    }
    #promote(job, priority) {
        if (priority <= (job.pendingPriority ?? job.priority)) {
            return;
        }
        if (job.pending) {
            job.priority = priority;
            return;
        }
        if (this.#ticking) {
            job.pendingPriority = Math.max(job.pendingPriority ?? job.priority, priority);
            this.#deferredPromotions.add(job);
            return;
        }
        this.#removeActive(job);
        job.priority = priority;
        this.#appendActive(job);
    }
    #flushPending() {
        while (this.#pendingHead) {
            const JOB = this.#pendingHead;
            this.#removePending(JOB);
            if (!JOB.active) {
                continue;
            }
            this.#appendActive(JOB);
        }
    }
    #applyDeferredPromotions() {
        for (const JOB of this.#deferredPromotions) {
            const PRIORITY = JOB.pendingPriority;
            JOB.pendingPriority = null;
            if (!JOB.active || PRIORITY === null || PRIORITY <= JOB.priority) {
                continue;
            }
            this.#removeActive(JOB);
            JOB.priority = PRIORITY;
            this.#appendActive(JOB);
        }
        this.#deferredPromotions.clear();
    }
    #nextJob() {
        for (let attempt = 0; attempt < PRIORITY_SLOTS.length; attempt++) {
            const PRIORITY = PRIORITY_SLOTS[this.#priorityCursor];
            this.#priorityCursor = (this.#priorityCursor + 1) % PRIORITY_SLOTS.length;
            const QUEUE = this.#queues[PRIORITY];
            if (!QUEUE.head) {
                continue;
            }
            const JOB = QUEUE.head;
            if (QUEUE.head !== QUEUE.tail) {
                QUEUE.head = JOB.next;
                QUEUE.head.previous = null;
                JOB.previous = QUEUE.tail;
                JOB.next = null;
                QUEUE.tail.next = JOB;
                QUEUE.tail = JOB;
            }
            return JOB;
        }
        return null;
    }
    #recordFirstService(job, tickId) {
        if (job.firstServed) {
            return;
        }
        const WAIT_TICKS = job.enqueuedAtTick === null ? 0 : Math.max(0, tickId - job.enqueuedAtTick);
        job.firstServed = true;
        this.#stats.waitedJobs++;
        this.#stats.waitingTicksTotal += WAIT_TICKS;
        this.#stats.maxWaitTicks = Math.max(this.#stats.maxWaitTicks, WAIT_TICKS);
        this.#stats.lastTickWaitedJobs++;
        this.#stats.lastTickWaitingTicks += WAIT_TICKS;
        this.#stats.lastTickMaxWaitTicks = Math.max(this.#stats.lastTickMaxWaitTicks, WAIT_TICKS);
    }
    #validateStepResult(job, value, maxUnits) {
        if (
            value === null ||
            typeof value !== 'object' ||
            Array.isArray(value) ||
            typeof value.done !== 'boolean' ||
            !Number.isSafeInteger(value.unitsUsed) ||
            value.unitsUsed < 1 ||
            value.unitsUsed > maxUnits
        ) {
            this.#retire(job, 'cancelled');
            throw new TypeError('step() must return {done, unitsUsed} within its supplied maxUnits');
        }
        return value;
    }
    #isValid(job) {
        if (!job.isValid) {
            return true;
        }
        try {
            return job.isValid();
        } catch (error) {
            this.#retire(job, 'cancelled');
            throw error;
        }
    }
    #enqueue = (request) => {
        this.#assertUsable();
        if (request === null || typeof request !== 'object' || Array.isArray(request)) {
            throw new TypeError('request must be an object');
        }
        const {
            key: KEY,
            owner: OWNER,
            priority: PRIORITY = 1,
            step: STEP,
            isValid: IS_VALID,
            onComplete: ON_COMPLETE,
        } = request;
        if (
            !(typeof KEY === 'string' || (typeof KEY === 'number' && Number.isSafeInteger(KEY))) ||
            typeof STEP !== 'function'
        ) {
            throw new TypeError('key must be a string or safe integer and step must be a function');
        }
        if (!Number.isSafeInteger(PRIORITY) || PRIORITY < 0 || PRIORITY > 2) {
            throw new RangeError('priority must be 0, 1 or 2');
        }
        if (IS_VALID !== undefined && typeof IS_VALID !== 'function') {
            throw new TypeError('isValid must be a function');
        }
        if (ON_COMPLETE !== undefined && typeof ON_COMPLETE !== 'function') {
            throw new TypeError('onComplete must be a function');
        }
        const EXISTING = this.#byKey.get(KEY);
        if (EXISTING) {
            if (EXISTING.owner !== OWNER) {
                throw new Error('duplicate key must use the same owner');
            }
            this.#stats.jobsMerged++;
            this.#promote(EXISTING, PRIORITY);
            return false;
        }
        const JOB = {
            key: KEY,
            owner: OWNER,
            priority: PRIORITY,
            step: STEP,
            isValid: IS_VALID,
            onComplete: ON_COMPLETE,
            sequence: this.#nextSequence++,
            enqueuedAtTick: this.#lastTickId,
            firstServed: false,
            active: true,
            pending: false,
            pendingPriority: null,
            previous: null,
            next: null,
        };
        this.#byKey.set(KEY, JOB);
        this.#addOwner(JOB);
        this.#queueCount++;
        this.#stats.jobsQueued++;
        if (this.#ticking) {
            this.#appendPending(JOB);
        } else {
            this.#appendActive(JOB);
        }
        return true;
    };
    #cancel = (key) => {
        if (this.#disposed) {
            return false;
        }
        const JOB = this.#byKey.get(key);
        return JOB ? this.#retire(JOB, 'cancelled') : false;
    };
    #cancelOwner = (owner) => {
        if (this.#disposed) {
            return 0;
        }
        const OWNER_JOBS = this.#byOwner.get(owner);
        if (!OWNER_JOBS) {
            return 0;
        }
        let cancelled = 0;
        for (const JOB of OWNER_JOBS) {
            if (this.#retire(JOB, 'cancelled')) {
                cancelled++;
            }
        }
        return cancelled;
    };
    #tick = (tickId) => {
        this.#assertUsable();
        if (!Number.isSafeInteger(tickId) || tickId < 0 || (this.#lastTickId !== null && tickId <= this.#lastTickId)) {
            throw new RangeError('tickId must be a strictly increasing non-negative safe integer');
        }
        if (this.#ticking) {
            throw new Error('tick() is not reentrant');
        }
        const STARTED_AT = this.#readClock();
        this.#ticking = true;
        this.#lastTickId = tickId;
        this.#sequenceCutoff = this.#nextSequence - 1;
        this.#eligibleRemaining = this.#activeCount;
        this.#stats.ticks++;
        this.#stats.lastTickId = tickId;
        this.#stats.lastTickUnits = 0;
        this.#stats.lastTickCompleted = 0;
        this.#stats.lastTickWaitedJobs = 0;
        this.#stats.lastTickWaitingTicks = 0;
        this.#stats.lastTickMaxWaitTicks = 0;
        this.#stats.lastTickBudgetExhausted = false;
        try {
            while (this.#stats.lastTickUnits < this.#unitsPerTick && this.#eligibleRemaining > 0) {
                const JOB = this.#nextJob();
                if (!JOB) {
                    break;
                }
                const VALID = this.#isValid(JOB);
                if (!JOB.active) {
                    continue;
                }
                if (!VALID) {
                    this.#retire(JOB, 'cancelled');
                    continue;
                }
                const MAX_UNITS = Math.min(this.#quantumUnits, this.#unitsPerTick - this.#stats.lastTickUnits);
                this.#stepContext.tickId = tickId;
                this.#stepContext.key = JOB.key;
                this.#stepContext.maxUnits = MAX_UNITS;
                this.#recordFirstService(JOB, tickId);
                let result;
                try {
                    result = this.#validateStepResult(JOB, JOB.step(this.#stepContext), MAX_UNITS);
                } catch (error) {
                    if (JOB.active) {
                        this.#retire(JOB, 'cancelled');
                    }
                    throw error;
                }
                this.#stats.lastTickUnits += result.unitsUsed;
                this.#stats.unitsProcessed += result.unitsUsed;
                if (!JOB.active || !result.done) {
                    continue;
                }
                const STILL_VALID = this.#isValid(JOB);
                if (!JOB.active) {
                    continue;
                }
                if (!STILL_VALID) {
                    this.#retire(JOB, 'cancelled');
                    continue;
                }
                this.#retire(JOB, 'completed');
                if (JOB.onComplete) {
                    JOB.onComplete({ key: JOB.key, owner: JOB.owner, result: result.result });
                }
            }
            this.#stats.lastTickBudgetExhausted =
                this.#stats.lastTickUnits === this.#unitsPerTick && this.#eligibleRemaining > 0;
            if (this.#stats.lastTickBudgetExhausted) {
                this.#stats.budgetExhaustions++;
            }
            return this.#stats.lastTickUnits;
        } finally {
            try {
                const ELAPSED_MS = this.#readClock() - STARTED_AT;
                this.#stats.lastTickMs = ELAPSED_MS;
                this.#stats.totalTickMs += ELAPSED_MS;
                this.#stats.maxTickMs = Math.max(this.#stats.maxTickMs, ELAPSED_MS);
            } finally {
                if (!this.#disposed) {
                    this.#applyDeferredPromotions();
                    this.#flushPending();
                } else {
                    this.#deferredPromotions.clear();
                }
                this.#stepContext.key = null;
                this.#stepContext.maxUnits = 0;
                this.#ticking = false;
            }
        }
    };
    #dispose = () => {
        if (this.#disposed) {
            return;
        }
        this.#disposed = true;
        for (const JOB of this.#byKey.values()) {
            this.#retire(JOB, 'cancelled');
        }
        this.#byOwner.clear();
        this.#deferredPromotions.clear();
        this.#pendingHead = null;
        this.#pendingTail = null;
        this.#pendingCount = 0;
        this.#activeCount = 0;
        this.#queueCount = 0;
        for (const QUEUE of this.#queues) {
            QUEUE.head = null;
            QUEUE.tail = null;
            QUEUE.count = 0;
        }
        this.#stepContext.key = null;
        this.#stepContext.maxUnits = 0;
    };
}
