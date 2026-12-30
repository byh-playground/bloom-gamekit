// modules/simloop/deadline.js
function createDeadlineScheduler(...args) {
  return new DeadlineScheduler().open(...args);
}
var DeadlineScheduler = class {
  #getIntervalMs;
  #pulse;
  #maxBacklogTicks;
  #now;
  #clearTimer;
  #onGap;
  #active;
  #timerPending;
  #timerHandle;
  #generation;
  #intervalMs;
  #deadline;
  #lastPulseAt;
  #lastNow;
  #dispatchingWake;
  #arm;
  open({
    getIntervalMs,
    getDeadlineMs,
    pulse,
    maxBacklogTicks = 8,
    now = () => performance.now(),
    setTimer = setTimeout,
    clearTimer = clearTimeout,
    onGap
  } = {}) {
    const OWNER = this;
    this.#getIntervalMs = getIntervalMs;
    this.#pulse = pulse;
    this.#maxBacklogTicks = maxBacklogTicks;
    this.#now = now;
    this.#clearTimer = clearTimer;
    this.#onGap = onGap;
    if (getDeadlineMs !== void 0) {
      if (this.#getIntervalMs !== void 0) {
        throw new TypeError("choose getDeadlineMs or getIntervalMs");
      }
      return ownedDeadline({
        getDeadlineMs,
        pulse: this.#pulse,
        now: this.#now,
        setTimer,
        clearTimer: this.#clearTimer
      });
    }
    if (typeof this.#getIntervalMs !== "function") {
      throw new TypeError("getIntervalMs must be a function");
    }
    if (typeof this.#pulse !== "function") {
      throw new TypeError("pulse must be a function");
    }
    if (!Number.isSafeInteger(this.#maxBacklogTicks) || this.#maxBacklogTicks < 1) {
      throw new RangeError("maxBacklogTicks must be a positive safe integer");
    }
    if (typeof this.#now !== "function") {
      throw new TypeError("now must be a function");
    }
    if (typeof setTimer !== "function") {
      throw new TypeError("setTimer must be a function");
    }
    if (typeof this.#clearTimer !== "function") {
      throw new TypeError("clearTimer must be a function");
    }
    if (this.#onGap !== void 0 && typeof this.#onGap !== "function") {
      throw new TypeError("onGap must be a function");
    }
    this.#active = false;
    this.#timerPending = false;
    this.#generation = 0;
    this.#deadline = null;
    this.#lastPulseAt = null;
    this.#lastNow = null;
    this.#dispatchingWake = false;
    this.#arm = (token) => {
      if (!this.#active || token !== this.#generation || this.#timerPending) {
        return;
      }
      const TIMESTAMP = this.#readNow();
      const DELAY = Math.max(0, this.#deadline - TIMESTAMP);
      this.#timerPending = true;
      this.#timerHandle = setTimer(() => this.#dispatchRegular(token), DELAY);
    };
    return {
      start: this.#start,
      stop: this.#stop,
      wake: this.#wake,
      rebase: this.#rebase,
      get running() {
        return OWNER.#active;
      },
      get deadlineMs() {
        return OWNER.#deadline;
      }
    };
  }
  #readNow() {
    const VALUE = (0, this.#now)();
    if (!Number.isFinite(VALUE)) {
      throw new RangeError("now() must return a finite timestamp");
    }
    if (this.#lastNow !== null && VALUE < this.#lastNow) {
      throw new RangeError("now() must be monotonic");
    }
    this.#lastNow = VALUE;
    return VALUE;
  }
  #readInterval() {
    const VALUE = (0, this.#getIntervalMs)();
    if (!Number.isFinite(VALUE) || VALUE <= 0) {
      throw new RangeError("getIntervalMs() must return a positive finite interval");
    }
    return VALUE;
  }
  #clearPendingTimer() {
    if (!this.#timerPending) {
      return;
    }
    this.#timerPending = false;
    (0, this.#clearTimer)(this.#timerHandle);
    this.#timerHandle = void 0;
  }
  #dispatchRegular(token) {
    if (!this.#active || token !== this.#generation) {
      return;
    }
    this.#timerPending = false;
    this.#timerHandle = void 0;
    const TIMESTAMP = this.#readNow();
    if (TIMESTAMP < this.#deadline) {
      this.#arm(token);
      return;
    }
    const INTERVAL = this.#intervalMs;
    const LATENESS = TIMESTAMP - this.#deadline;
    if (!Number.isFinite(LATENESS)) {
      throw new RangeError("clock gap is outside the supported range");
    }
    const DUE = Math.floor(LATENESS / INTERVAL) + 1;
    const ELAPSED_MS = this.#lastPulseAt === null ? INTERVAL : TIMESTAMP - this.#lastPulseAt;
    const MAX_GAP_MS = INTERVAL * this.#maxBacklogTicks;
    if (ELAPSED_MS > MAX_GAP_MS) {
      const DROPPED_TICKS = Math.max(0, DUE - 1);
      this.#deadline = TIMESTAMP + INTERVAL;
      if (!Number.isFinite(this.#deadline)) {
        throw new RangeError("next deadline is outside the supported range");
      }
      this.#lastPulseAt = TIMESTAMP;
      (0, this.#onGap)?.({
        elapsedMs: ELAPSED_MS,
        droppedTicks: DROPPED_TICKS,
        timestamp: TIMESTAMP,
        scheduledAtMs: TIMESTAMP
      });
      if (!this.#active || token !== this.#generation) {
        return;
      }
      (0, this.#pulse)(TIMESTAMP, {
        due: 1,
        scheduledAtMs: TIMESTAMP
      });
    } else {
      const SCHEDULED_AT_MS = this.#deadline;
      this.#deadline += DUE * INTERVAL;
      if (!Number.isFinite(this.#deadline)) {
        throw new RangeError("next deadline is outside the supported range");
      }
      this.#lastPulseAt = TIMESTAMP;
      (0, this.#pulse)(TIMESTAMP, {
        due: DUE,
        scheduledAtMs: SCHEDULED_AT_MS
      });
    }
    if (this.#active && token === this.#generation) {
      this.#arm(token);
    }
  }
  #rebase = (timestampMs) => {
    const TIMESTAMP = timestampMs === void 0 ? this.#readNow() : timestampMs;
    if (!Number.isFinite(TIMESTAMP)) {
      throw new RangeError("rebase timestamp must be finite");
    }
    if (this.#lastNow !== null && TIMESTAMP < this.#lastNow) {
      throw new RangeError("rebase timestamp must be monotonic");
    }
    this.#lastNow = TIMESTAMP;
    this.#intervalMs = this.#readInterval();
    this.#deadline = TIMESTAMP + this.#intervalMs;
    if (!Number.isFinite(this.#deadline)) {
      throw new RangeError("next deadline is outside the supported range");
    }
    this.#lastPulseAt = TIMESTAMP;
    this.#generation += 1;
    this.#clearPendingTimer();
    if (this.#active) {
      this.#arm(this.#generation);
    }
  };
  #stop = () => {
    this.#generation += 1;
    this.#active = false;
    this.#deadline = null;
    this.#lastPulseAt = null;
    this.#clearPendingTimer();
  };
  #start = () => {
    if (this.#active) {
      return;
    }
    const TIMESTAMP = this.#readNow();
    this.#intervalMs = this.#readInterval();
    this.#deadline = TIMESTAMP + this.#intervalMs;
    if (!Number.isFinite(this.#deadline)) {
      throw new RangeError("next deadline is outside the supported range");
    }
    this.#lastPulseAt = TIMESTAMP;
    this.#active = true;
    this.#generation += 1;
    this.#arm(this.#generation);
  };
  #wake = () => {
    if (!this.#active || this.#dispatchingWake) {
      return;
    }
    const TIMESTAMP = this.#readNow();
    this.#lastPulseAt = TIMESTAMP;
    this.#dispatchingWake = true;
    try {
      (0, this.#pulse)(TIMESTAMP, {
        due: 0,
        scheduledAtMs: null
      });
    } finally {
      this.#dispatchingWake = false;
    }
  };
};
function ownedDeadline(options, ...args) {
  return new LoopDeadline().open(options, ...args);
}
var LoopDeadline = class {
  #getDeadlineMs;
  #pulse;
  #now;
  #setTimer;
  #clearTimer;
  #active;
  #handle;
  #generation;
  #deadline;
  #last;
  #dispatching;
  open({ getDeadlineMs, pulse, now, setTimer, clearTimer }) {
    const OWNER = this;
    this.#getDeadlineMs = getDeadlineMs;
    this.#pulse = pulse;
    this.#now = now;
    this.#setTimer = setTimer;
    this.#clearTimer = clearTimer;
    for (const CALLBACK of [this.#getDeadlineMs, this.#pulse, this.#now, this.#setTimer, this.#clearTimer]) {
      if (typeof CALLBACK !== "function") {
        throw new TypeError("deadline callback");
      }
    }
    this.#active = false;
    this.#generation = 0;
    this.#deadline = null;
    this.#last = -Infinity;
    this.#dispatching = false;
    return {
      start: this.#start,
      stop: this.#stop,
      rebase: this.#rebase,
      wake: this.#wake,
      get running() {
        return OWNER.#active;
      },
      get deadlineMs() {
        return OWNER.#deadline;
      }
    };
  }
  #readNow() {
    const T = (0, this.#now)();
    if (!Number.isFinite(T) || T < this.#last) {
      throw new RangeError("now must be finite and monotonic");
    }
    this.#last = T;
    return T;
  }
  #clear() {
    if (this.#handle !== void 0) {
      (0, this.#clearTimer)(this.#handle);
    }
    this.#handle = void 0;
  }
  #arm() {
    if (!this.#active) {
      return;
    }
    this.#clear();
    const T = this.#readNow(), NEXT = (0, this.#getDeadlineMs)();
    if (NEXT !== null && !Number.isFinite(NEXT)) {
      throw new RangeError("deadline must be finite or null");
    }
    this.#deadline = NEXT ?? T;
    const TOKEN = this.#generation;
    this.#handle = (0, this.#setTimer)(
      () => {
        if (!this.#active || TOKEN !== this.#generation) {
          return;
        }
        this.#handle = void 0;
        const AT = this.#readNow();
        if (AT < this.#deadline) {
          this.#arm();
          return;
        }
        this.#dispatching = true;
        try {
          (0, this.#pulse)(AT, {
            due: 0,
            scheduledAtMs: this.#deadline
          });
        } finally {
          this.#dispatching = false;
          if (this.#active && TOKEN === this.#generation) {
            this.#arm();
          }
        }
      },
      Math.max(1, this.#deadline - T)
    );
  }
  #start = () => {
    if (this.#active) {
      return;
    }
    this.#active = true;
    this.#generation++;
    this.#arm();
  };
  #stop = () => {
    this.#active = false;
    this.#generation++;
    this.#clear();
    this.#deadline = null;
  };
  #rebase = () => {
    this.#generation++;
    if (this.#active) {
      this.#arm();
    }
  };
  #wake = () => {
    if (!this.#active || this.#dispatching) {
      return;
    }
    this.#dispatching = true;
    try {
      (0, this.#pulse)(this.#readNow(), {
        due: 0,
        scheduledAtMs: null
      });
    } finally {
      this.#dispatching = false;
      this.#arm();
    }
  };
};

// modules/game-server/star-relay-clock.js
function createStarRelayClock(...args) {
  return new StarRelayClock(...args);
}
var StarRelayClock = class {
  #tickRate;
  #inputRelayHz;
  #pulsesPerTick;
  #intervalMs;
  constructor({ tickRate, inputRelayHz = tickRate * 2 } = {}) {
    this.#tickRate = tickRate;
    this.#inputRelayHz = inputRelayHz;
    if (!Number.isSafeInteger(this.#tickRate) || this.#tickRate < 1 || this.#tickRate > 240 || !Number.isSafeInteger(this.#inputRelayHz) || this.#inputRelayHz > 1e3 || this.#inputRelayHz < this.#tickRate || this.#inputRelayHz % this.#tickRate !== 0) {
      throw new RangeError("The input relay rate must be a positive integer multiple of tickRate");
    }
    this.#pulsesPerTick = this.#inputRelayHz / this.#tickRate;
    this.#intervalMs = 1e3 / this.#inputRelayHz;
    this.sealHz = this.#tickRate;
    this.inputRelayHz = this.#inputRelayHz;
    this.tickMs = this.#intervalMs;
    this.schedule = this.#schedule;
    this.cancel = this.#cancel;
    this.createPulse = this.#createPulse;
    Object.freeze(this);
  }
  #schedule = (pulse) => {
    const DEADLINE = createDeadlineScheduler({
      getIntervalMs: () => this.#intervalMs,
      pulse: (_now, { due }) => pulse(due)
    });
    DEADLINE.start();
    return DEADLINE;
  };
  #cancel = (deadline) => {
    deadline.stop();
  };
  #createPulse = ({ forwardInputs, sealTick } = {}) => {
    if (typeof forwardInputs !== "function" || typeof sealTick !== "function") {
      throw new TypeError("Star relay pulse needs forwardInputs and sealTick callbacks");
    }
    return new RelayPulse(this.#pulsesPerTick, forwardInputs, sealTick).pulse;
  };
};
var RelayPulse = class {
  #phase = 0;
  #pulsesPerTick;
  #forwardInputs;
  #sealTick;
  constructor(pulsesPerTick, forwardInputs, sealTick) {
    this.#pulsesPerTick = pulsesPerTick;
    this.#forwardInputs = forwardInputs;
    this.#sealTick = sealTick;
  }
  pulse = (due = 1) => {
    if (!Number.isSafeInteger(due) || due < 1) {
      throw new RangeError("Relay pulse due must be a positive safe integer");
    }
    (0, this.#forwardInputs)();
    const PULSES = this.#phase + due % this.#pulsesPerTick;
    const SEALS = Math.floor(due / this.#pulsesPerTick) + Math.floor(PULSES / this.#pulsesPerTick);
    this.#phase = PULSES % this.#pulsesPerTick;
    for (let i = 0; i < SEALS; i++) {
      (0, this.#sealTick)();
    }
  };
};

// modules/game-server/relay-runtime.js
function createRelayRuntime(...args) {
  return new RelayRuntime(...args);
}
var RelayRuntime = class {
  #createCore;
  #tickMs;
  #onError;
  #schedule;
  #cancel;
  #core;
  #timer;
  #closed;
  constructor({ createCore, tickMs, onError = () => {
  }, schedule = setInterval, cancel = clearInterval } = {}) {
    this.#createCore = createCore;
    this.#tickMs = tickMs;
    this.#onError = onError;
    this.#schedule = schedule;
    this.#cancel = cancel;
    if (typeof this.#createCore !== "function" || !Number.isFinite(this.#tickMs) || this.#tickMs <= 0) {
      throw new TypeError("Invalid relay runtime options");
    }
    this.#core = null;
    this.#timer = null;
    this.#closed = false;
    this.connect = this.#connect;
    this.inspect = this.#getCore;
    this.close = this.#close;
  }
  #stopTimer() {
    if (this.#timer !== null) {
      (0, this.#cancel)(this.#timer);
      this.#timer = null;
    }
  }
  #report(error) {
    try {
      (0, this.#onError)(error);
    } catch {
    }
  }
  #release() {
    this.#stopTimer();
    const OLD = this.#core;
    this.#core = null;
    try {
      OLD?.close();
    } catch (error) {
      this.#report(error);
    }
  }
  #pulse = (due) => {
    try {
      if (due === void 0) {
        this.#core.pulse();
      } else {
        if (!Number.isSafeInteger(due) || due < 1) {
          throw new RangeError("Relay pulse due must be a positive safe integer");
        }
        this.#core.pulse(due);
      }
      if (!this.#core.size) {
        this.#stopTimer();
      }
    } catch (error) {
      this.#release();
      this.#report(error);
    }
  };
  #getCore = () => {
    if (this.#closed) {
      throw new Error("Relay closed");
    }
    if (!this.#core) {
      this.#core = (0, this.#createCore)();
    }
    return this.#core;
  };
  #connect = (socket) => {
    const CORE = this.#getCore();
    try {
      const CONNECTED = CORE.connect(socket);
      if (CORE.size && this.#timer === null) {
        this.#timer = (0, this.#schedule)(this.#pulse, this.#tickMs);
      }
      return CONNECTED;
    } catch (error) {
      this.#release();
      this.#report(error);
      throw error;
    }
  };
  #close = () => {
    this.#closed = true;
    this.#release();
  };
};

// modules/game-server/channel-pool.js
var ChannelPool = class _ChannelPool {
  // Slots live with the channel, not with its directory or WebSocket router.
  static createChannelSeats(options) {
    return createSeats(options);
  }
  static assertPartySize(size) {
    if (!Number.isSafeInteger(size) || size < 2) {
      throw new RangeError("A party must contain at least two players");
    }
  }
  static validSeatToken(value) {
    return typeof value === "string" && value.length > 0 && value.length <= 512;
  }
  static assertSeatBoundary(roomId, epoch, cutoffAt) {
    if (!_ChannelPool.validSeatToken(roomId) || !Number.isSafeInteger(epoch) || epoch < 0 || !Number.isFinite(cutoffAt)) {
      throw new RangeError("Invalid seat recovery boundary");
    }
  }
  static recoverSeatEntries(entries, capacity, cutoffAt, reconnectMs, reservationMs, restoredAt) {
    if (!Array.isArray(entries) || entries.length > capacity) {
      throw new RangeError("Invalid seat recovery occupancy");
    }
    const SEATS = /* @__PURE__ */ new Map();
    for (const ROW of entries) {
      if (!Array.isArray(ROW) || ROW.length !== 4) {
        throw new RangeError("Invalid seat recovery record");
      }
      const [TICKET, PHASE, EXPIRY, CONNECTION] = ROW;
      if (!_ChannelPool.validSeatToken(TICKET) || SEATS.has(TICKET)) {
        throw new RangeError("Invalid seat recovery ticket");
      }
      if (PHASE === "active") {
        if (EXPIRY !== null || !_ChannelPool.validSeatToken(CONNECTION)) {
          throw new RangeError("Invalid seat recovery connection");
        }
        const HELD_UNTIL = cutoffAt + reconnectMs;
        SEATS.set(
          TICKET,
          HELD_UNTIL > restoredAt ? { phase: "held", expiresAt: HELD_UNTIL, retiredConnection: CONNECTION } : null
        );
      } else if (PHASE === "held" || PHASE === "reserved") {
        if (!Number.isFinite(EXPIRY) || EXPIRY <= cutoffAt || EXPIRY > cutoffAt + (PHASE === "held" ? reconnectMs : reservationMs) || CONNECTION !== null && (PHASE !== "held" || !_ChannelPool.validSeatToken(CONNECTION))) {
          throw new RangeError("Invalid seat recovery expiry");
        }
        SEATS.set(
          TICKET,
          EXPIRY > restoredAt ? { phase: PHASE, expiresAt: EXPIRY, retiredConnection: CONNECTION ?? void 0 } : null
        );
      } else {
        throw new RangeError("Invalid seat recovery phase");
      }
    }
    return [...SEATS].filter(([, seat]) => seat !== null);
  }
  /**
   * Recover seats after an explicitly fenced owner crash. No new ticket is issued.
   * The authenticated caller must prove the original cutoff is exact and fence the original owner before restore.
   * The digest must not come from the same untrusted candidate bytes. Clocks must share the same time basis.
   */
  static async restoreChannelSeats(raw, { roomId, epoch, nextEpoch, cutoffAt, sha256, options }) {
    _ChannelPool.assertSeatBoundary(roomId, epoch, cutoffAt);
    if (!Number.isSafeInteger(nextEpoch) || nextEpoch <= epoch) {
      throw new RangeError("Seat recovery requires a newer fenced epoch");
    }
    const {
      capacity: CAPACITY,
      reservationMs: RESERVATION_MS = 12e3,
      reconnectMs: RECONNECT_MS = 3e4,
      now: CLOCK = Date.now
    } = options;
    createSeats(options);
    const MAX_SIZE = Math.min(16 * 1024 * 1024, 4096 + CAPACITY * 6300);
    if (typeof raw !== "string" || raw.length > MAX_SIZE || !/^[0-9a-f]{64}$/.test(sha256 ?? "")) {
      throw new TypeError("Invalid seat recovery proof");
    }
    const HASH = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(raw));
    const ACTUAL = [...new Uint8Array(HASH)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
    if (ACTUAL !== sha256) {
      throw new Error("Seat recovery digest mismatch");
    }
    const SNAPSHOT = JSON.parse(raw);
    if (SNAPSHOT?.schema !== 1 || SNAPSHOT.roomId !== roomId || SNAPSHOT.epoch !== epoch || SNAPSHOT.cutoffAt !== cutoffAt || SNAPSHOT.capacity !== CAPACITY || SNAPSHOT.reservationMs !== RESERVATION_MS || SNAPSHOT.reconnectMs !== RECONNECT_MS) {
      throw new Error("Seat recovery room, epoch, boundary, or limits mismatch");
    }
    const AT = CLOCK();
    if (!Number.isFinite(AT) || AT < cutoffAt) {
      throw new RangeError("Seat recovery clock is behind the certified cutoff");
    }
    return createSeats(
      options,
      _ChannelPool.recoverSeatEntries(SNAPSHOT.entries, CAPACITY, cutoffAt, RECONNECT_MS, RESERVATION_MS, AT)
    );
  }
};
var CREATE_CHANNEL_SEATS = ChannelPool.createChannelSeats;
var RESTORE_CHANNEL_SEATS = ChannelPool.restoreChannelSeats;
function createSeats(options, ...args) {
  return new Seats().open(options, ...args);
}
var Seats = class {
  #capacity;
  #reservationMs;
  #reconnectMs;
  #now;
  #token;
  #seats;
  open({ capacity, reservationMs = 12e3, reconnectMs = 3e4, now = Date.now, token = () => crypto.randomUUID() }, entries = []) {
    const OWNER = this;
    this.#capacity = capacity;
    this.#reservationMs = reservationMs;
    this.#reconnectMs = reconnectMs;
    this.#now = now;
    this.#token = token;
    if (!Number.isSafeInteger(this.#capacity) || this.#capacity < 1 || !Number.isFinite(this.#reservationMs) || this.#reservationMs <= 0 || !Number.isFinite(this.#reconnectMs) || this.#reconnectMs < 0) {
      throw new RangeError("Invalid channel seat options");
    }
    this.#seats = new Map(entries);
    return {
      /** Capture only a certified cutoff; contains bearer tickets and must stay in trusted RAM. */
      captureRecovery: this.#captureRecovery,
      get size() {
        OWNER.#sweep((0, OWNER.#now)());
        return OWNER.#seats.size;
      },
      reserve: this.#reserve,
      reserveParty: this.#reserveParty,
      cancelParty: this.#cancelParty,
      claim: this.#claim,
      tryResume: this.#tryResume,
      resume: this.#resume,
      disconnect: this.#disconnect,
      cancel: this.#cancel
    };
  }
  #sweep(at) {
    for (const [KEY2, SEAT] of this.#seats) {
      if (SEAT.expiresAt <= at) {
        this.#seats.delete(KEY2);
      }
    }
  }
  #reserveParty = (size) => {
    ChannelPool.assertPartySize(size);
    const AT = (0, this.#now)();
    this.#sweep(AT);
    if (size > this.#capacity - this.#seats.size) {
      return null;
    }
    const TICKETS = /* @__PURE__ */ new Set();
    for (let i = 0; i < size; i++) {
      const TICKET = (0, this.#token)();
      if (!ChannelPool.validSeatToken(TICKET) || this.#seats.has(TICKET) || TICKETS.has(TICKET)) {
        throw new Error("Invalid or duplicate seat ticket");
      }
      TICKETS.add(TICKET);
    }
    const EXPIRES_AT = AT + this.#reservationMs;
    for (const TICKET of TICKETS) {
      this.#seats.set(TICKET, { phase: "reserved", expiresAt: EXPIRES_AT });
    }
    return { tickets: [...TICKETS], expiresAt: EXPIRES_AT };
  };
  #cancel = (ticket) => {
    return this.#seats.get(ticket)?.phase === "reserved" && this.#seats.delete(ticket);
  };
  #activate(key) {
    const CONNECTION = (0, this.#token)();
    const RETIRED = this.#seats.get(key)?.retiredConnection;
    if (RETIRED !== void 0 && RETIRED === CONNECTION) {
      throw new Error("Connection issuer reused a fenced connection token");
    }
    this.#seats.set(key, { phase: "active", expiresAt: Infinity, connection: CONNECTION });
    return CONNECTION;
  }
  #tryResume = (ticket) => {
    this.#sweep((0, this.#now)());
    const SEAT = this.#seats.get(ticket);
    if (SEAT?.phase === "active") {
      return { status: "already-connected" };
    }
    if (SEAT?.phase !== "held") {
      return { status: "invalid-session" };
    }
    return { status: "resumed", connection: this.#activate(ticket) };
  };
  #captureRecovery = ({ roomId, epoch }) => {
    const CUTOFF_AT = (0, this.#now)();
    ChannelPool.assertSeatBoundary(roomId, epoch, CUTOFF_AT);
    this.#sweep(CUTOFF_AT);
    return JSON.stringify({
      schema: 1,
      roomId,
      epoch,
      cutoffAt: CUTOFF_AT,
      capacity: this.#capacity,
      reservationMs: this.#reservationMs,
      reconnectMs: this.#reconnectMs,
      entries: [...this.#seats].map(([ticket, seat]) => [
        ticket,
        seat.phase,
        seat.phase === "active" ? null : seat.expiresAt,
        seat.phase === "active" ? seat.connection : seat.retiredConnection ?? null
      ])
    });
  };
  #reserve = () => {
    const AT = (0, this.#now)();
    this.#sweep(AT);
    if (this.#seats.size >= this.#capacity) {
      return null;
    }
    const TICKET = (0, this.#token)();
    const EXPIRES_AT = AT + this.#reservationMs;
    this.#seats.set(TICKET, { phase: "reserved", expiresAt: EXPIRES_AT });
    return { ticket: TICKET, expiresAt: EXPIRES_AT };
  };
  #cancelParty = (tickets) => {
    if (!Array.isArray(tickets)) {
      throw new TypeError("Expected a list of party tickets");
    }
    this.#sweep((0, this.#now)());
    let count = 0;
    for (const TICKET of tickets) {
      if (this.#cancel(TICKET)) {
        count++;
      }
    }
    return count;
  };
  #claim = (ticket) => {
    this.#sweep((0, this.#now)());
    return this.#seats.get(ticket)?.phase === "reserved" ? { connection: this.#activate(ticket) } : null;
  };
  #resume = (ticket) => {
    const RESULT = this.#tryResume(ticket);
    return RESULT.status === "resumed" ? { connection: RESULT.connection } : null;
  };
  #disconnect = (ticket, connection, { hold = true } = {}) => {
    const SEAT = this.#seats.get(ticket);
    if (SEAT?.phase !== "active" || SEAT.connection !== connection) {
      return false;
    }
    if (!hold || !this.#reconnectMs) {
      this.#seats.delete(ticket);
    } else {
      this.#seats.set(ticket, { phase: "held", expiresAt: (0, this.#now)() + this.#reconnectMs });
    }
    return true;
  };
};
function createChannelDirectory(options, ...args) {
  return new ChannelDirectory(options, ...args);
}
var ChannelDirectory = class {
  #nextChannelId;
  #selectInstance;
  #hosts;
  #channels;
  #limit;
  #pending;
  #opening;
  #ready;
  constructor({
    instances,
    maxChannels,
    mode = "auto",
    nextChannelId = () => crypto.randomUUID(),
    placements = [],
    selectInstance = (candidates) => candidates[0]?.id
  }) {
    this.#nextChannelId = nextChannelId;
    this.#selectInstance = selectInstance;
    if (!Array.isArray(instances) || !Number.isSafeInteger(maxChannels) || maxChannels < 1 || !["single", "auto"].includes(mode)) {
      throw new TypeError("Invalid channel directory options");
    }
    this.#hosts = /* @__PURE__ */ new Map();
    this.#channels = /* @__PURE__ */ new Map();
    this.#limit = mode === "single" ? 1 : maxChannels;
    for (const PORT of instances) {
      this.#register(PORT);
    }
    this.#pending = Promise.resolve();
    this.#opening = /* @__PURE__ */ new Map();
    this.#ready = this.#serialized(async () => {
      if (placements.length > this.#limit) {
        throw new RangeError("Too many channel placements");
      }
      for (const { channelId: CHANNEL_ID, instanceId: INSTANCE_ID } of placements) {
        const HOST = this.#hosts.get(INSTANCE_ID);
        if (!HOST || HOST.count >= HOST.port.maxChannels) {
          throw new RangeError("Instance placement is unavailable");
        }
        await this.#open(CHANNEL_ID, HOST);
      }
    });
    this.ready = this.#ready;
    this.registerInstance = this.#registerInstance;
    this.setAccepting = this.#setAccepting;
    this.assign = this.#assign;
    this.route = this.#route;
    this.list = this.#list;
    this.retire = this.#retire;
  }
  #register(port) {
    if (typeof port.id !== "string" || !port.id || this.#hosts.has(port.id) || !Number.isSafeInteger(port.maxChannels) || port.maxChannels < 1 || ["open", "reserve", "retire"].some((name) => typeof port[name] !== "function") || port.reserveParty !== void 0 && typeof port.reserveParty !== "function" || port.reserveIfReset !== void 0 && typeof port.reserveIfReset !== "function") {
      throw new TypeError("Invalid channel instance");
    }
    this.#hosts.set(port.id, { port, count: 0, accepting: true });
  }
  #serialized(run) {
    const OPERATION = this.#pending.then(run);
    this.#pending = OPERATION.catch(() => {
    });
    return OPERATION;
  }
  async #open(id, host) {
    if (!id || this.#channels.has(id)) {
      throw new Error("Duplicate or missing channel ID");
    }
    if (!this.#opening.has(id)) {
      this.#opening.set(id, host);
      host.count++;
    } else if (this.#opening.get(id) !== host) {
      throw new Error("Channel already allocated");
    }
    await host.port.open(id);
    this.#opening.delete(id);
    const ROUTE = Object.freeze({ channelId: id, instanceId: host.port.id });
    this.#channels.set(id, ROUTE);
    return ROUTE;
  }
  #registerInstance = (port) => {
    return this.#serialized(async () => {
      await this.#ready;
      this.#register(port);
    });
  };
  #setAccepting = (instanceId, accepting) => {
    return this.#serialized(async () => {
      await this.#ready;
      const HOST = this.#hosts.get(instanceId);
      if (!HOST) {
        return false;
      }
      HOST.accepting = Boolean(accepting);
      return true;
    });
  };
  #assign = ({ previousChannelId, partySize } = {}) => {
    return this.#serialized(async () => {
      await this.#ready;
      const PARTY = partySize !== void 0;
      if (PARTY) {
        ChannelPool.assertPartySize(partySize);
      }
      async function reserve(port, channelId) {
        if (!PARTY) {
          return port.reserve(channelId);
        }
        const LEASE = await port.reserveParty(channelId, partySize);
        if (LEASE === null) {
          return null;
        }
        const TICKETS = LEASE?.tickets;
        if (!Array.isArray(TICKETS) || TICKETS.length !== partySize || new Set(TICKETS).size !== partySize || !TICKETS.every(ChannelPool.validSeatToken) || !Number.isFinite(LEASE.expiresAt)) {
          throw new Error("Invalid party lease");
        }
        return { tickets: TICKETS, expiresAt: LEASE.expiresAt };
      }
      const PREVIOUS_ROUTE = this.#channels.get(previousChannelId);
      let unavailable = false;
      for (const ROUTE of this.#channels.values()) {
        if (ROUTE === PREVIOUS_ROUTE || !this.#hosts.get(ROUTE.instanceId).accepting) {
          continue;
        }
        try {
          const LEASE = await reserve(this.#hosts.get(ROUTE.instanceId).port, ROUTE.channelId);
          if (LEASE) {
            return { status: "assigned", route: ROUTE, ...LEASE };
          }
        } catch {
          unavailable = true;
        }
      }
      for (const [CHANNEL_ID, HOST2] of this.#opening) {
        if (CHANNEL_ID === previousChannelId || !HOST2.accepting) {
          continue;
        }
        try {
          const ROUTE = await this.#open(CHANNEL_ID, HOST2);
          const LEASE = await reserve(HOST2.port, CHANNEL_ID);
          if (LEASE) {
            return { status: "assigned", route: ROUTE, ...LEASE };
          }
        } catch {
          unavailable = true;
        }
      }
      const PREVIOUS_HOST = PREVIOUS_ROUTE ? this.#hosts.get(PREVIOUS_ROUTE.instanceId) : this.#opening.get(previousChannelId);
      if (!PARTY && PREVIOUS_HOST?.accepting && PREVIOUS_HOST.port.reserveIfReset) {
        try {
          const ROUTE = PREVIOUS_ROUTE ?? await this.#open(previousChannelId, PREVIOUS_HOST);
          const LEASE = await PREVIOUS_HOST.port.reserveIfReset(ROUTE.channelId);
          if (LEASE) {
            return { status: "assigned", route: ROUTE, ...LEASE };
          }
        } catch {
          unavailable = true;
        }
      }
      const CANDIDATES = [...this.#hosts.values()].filter(
        ({ port, count, accepting }) => accepting && count < port.maxChannels && (!PARTY || port.reserveParty)
      ).map(({ port, count }) => ({
        id: port.id,
        channels: count,
        maxChannels: port.maxChannels
      }));
      if (PARTY && !CANDIDATES.length && ![...this.#hosts.values()].some(({ port }) => port.reserveParty)) {
        return { status: "unavailable" };
      }
      if (this.#channels.size + this.#opening.size >= this.#limit || !CANDIDATES.length) {
        return { status: unavailable ? "unavailable" : "full" };
      }
      const ID = (0, this.#selectInstance)(CANDIDATES);
      const HOST = CANDIDATES.some((candidate) => candidate.id === ID) && this.#hosts.get(ID);
      if (!HOST) {
        return { status: "unavailable" };
      }
      try {
        const ROUTE = await this.#open((0, this.#nextChannelId)(), HOST);
        const LEASE = await reserve(HOST.port, ROUTE.channelId);
        return LEASE ? { status: "assigned", route: ROUTE, ...LEASE } : { status: "full" };
      } catch {
        return { status: "unavailable" };
      }
    });
  };
  #route = (channelId) => {
    return this.#channels.get(channelId) ?? null;
  };
  #list = () => {
    return [...this.#channels.values()];
  };
  #retire = (channelId) => {
    return this.#serialized(async () => {
      await this.#ready;
      const ROUTE = this.#channels.get(channelId);
      if (!ROUTE) {
        return false;
      }
      const HOST = this.#hosts.get(ROUTE.instanceId);
      if (!await HOST.port.retire(channelId)) {
        return false;
      }
      this.#channels.delete(channelId);
      HOST.count--;
      return true;
    });
  };
};
function createMemoryChannelInstance(options, ...args) {
  return new MemoryChannelInstance().open(options, ...args);
}
var MemoryChannelInstance = class {
  #id;
  #maxChannels;
  #createChannel;
  #seatOptions;
  #channels;
  open({ id, maxChannels, createChannel, seatOptions }) {
    this.#id = id;
    this.#maxChannels = maxChannels;
    this.#createChannel = createChannel;
    this.#seatOptions = seatOptions;
    if (!Number.isSafeInteger(this.#maxChannels) || this.#maxChannels < 1) {
      throw new RangeError("Invalid instance capacity");
    }
    this.#channels = /* @__PURE__ */ new Map();
    return {
      id: this.#id,
      maxChannels: this.#maxChannels,
      open: this.#open,
      get: this.#get,
      reserve: this.#reserve,
      reserveParty: this.#reserveParty,
      retire: this.#retire
    };
  }
  #seatsOf(channelId) {
    const CHANNEL = this.#channels.get(channelId);
    if (!CHANNEL) {
      throw new Error("Channel unavailable");
    }
    return CHANNEL.seats;
  }
  #open = (channelId) => {
    if (this.#channels.has(channelId)) {
      return;
    }
    if (this.#channels.size >= this.#maxChannels) {
      throw new Error("Instance full");
    }
    const SEATS = ChannelPool.createChannelSeats(this.#seatOptions);
    this.#channels.set(channelId, { seats: SEATS, runtime: (0, this.#createChannel)(channelId) });
  };
  #get = (channelId) => {
    return this.#channels.get(channelId) ?? null;
  };
  #reserve = (channelId) => {
    return this.#seatsOf(channelId).reserve();
  };
  #reserveParty = (channelId, size) => {
    return this.#seatsOf(channelId).reserveParty(size);
  };
  #retire = (channelId) => {
    const CHANNEL = this.#channels.get(channelId);
    if (!CHANNEL) {
      return true;
    }
    if (CHANNEL.seats.size) {
      return false;
    }
    CHANNEL.runtime.close();
    this.#channels.delete(channelId);
    return true;
  };
};

// modules/game-server/group-matchmaker.js
var KEY = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,47}$/;
var Profiles = class _Profiles {
  static key(value) {
    return typeof value === "string" && KEY.test(value);
  }
  static positive(value) {
    return Number.isSafeInteger(value) && value > 0 && value <= 2147483647;
  }
  #rules = /* @__PURE__ */ new Map();
  constructor(profiles) {
    if (!Array.isArray(profiles) || !profiles.length) {
      throw new TypeError("Missing matchmaking profiles");
    }
    for (const PROFILE of profiles) {
      this.#add(PROFILE);
    }
  }
  #add({ gameCode, mode = "default", capacity, minHumans = capacity, allowBotFill = false, countdownMs = 5e3 }) {
    if (!_Profiles.key(gameCode) || !_Profiles.key(mode) || !_Profiles.positive(capacity) || capacity < 2 || capacity > 8 || !_Profiles.positive(minHumans) || minHumans > capacity || typeof allowBotFill !== "boolean" || !(countdownMs === 0 || _Profiles.positive(countdownMs))) {
      throw new TypeError("Invalid group matchmaking profile");
    }
    const ID = gameCode + ":" + mode;
    if (this.#rules.has(ID)) {
      throw new TypeError("Duplicate group matchmaking profile");
    }
    this.#rules.set(ID, { gameCode, capacity, minHumans, allowBotFill, countdownMs });
  }
  lookup({ gameCode, mode = "default", version }) {
    if (!_Profiles.key(gameCode) || !_Profiles.key(mode) || typeof version !== "string" || !version.trim() || version.length > 128) {
      return null;
    }
    const RULE = this.#rules.get(gameCode + ":" + mode);
    return RULE && { rule: RULE, key: JSON.stringify([gameCode, version, mode]) };
  }
};
var Invitation = class {
  #timer;
  #accepted = /* @__PURE__ */ new Set();
  #done;
  constructor(members, timeout, done) {
    this.members = members;
    this.matchId = crypto.randomUUID();
    this.#done = done;
    const RULE = members[0].rule;
    this.invite = {
      type: "matched",
      matchId: this.matchId,
      roomCode: String(crypto.getRandomValues(new Uint32Array(1))[0] % 1e4).padStart(4, "0"),
      namespace: RULE.gameCode + ":group:" + this.matchId,
      playerCount: members.length,
      capacity: RULE.capacity,
      countdownMs: RULE.countdownMs
    };
    this.#timer = setTimeout(
      () => done(
        this,
        "accept-timeout",
        members.filter((c) => !this.#accepted.has(c))
      ),
      timeout
    );
  }
  cancel() {
    clearTimeout(this.#timer);
  }
  accept(client) {
    this.#accepted.add(client);
    if (this.#accepted.size === this.members.length) {
      this.#done(this, "start", []);
    }
  }
};
var GroupMatchmaker = class {
  #clients = /* @__PURE__ */ new Set();
  #queues = /* @__PURE__ */ new Map();
  #profiles;
  #max;
  #join;
  #wait;
  #accept;
  #closed = false;
  constructor({ profiles, maxConnections = 256, joinMs = 5e3, waitMs = 9e4, acceptMs = 5e3 }) {
    this.#profiles = new Profiles(profiles);
    if (![maxConnections, joinMs, waitMs, acceptMs].every(Profiles.positive)) {
      throw new TypeError("Invalid matchmaking limits");
    }
    this.#max = maxConnections;
    this.#join = joinMs;
    this.#wait = waitMs;
    this.#accept = acceptMs;
  }
  get size() {
    return this.#clients.size;
  }
  status(query) {
    const ENTRY = this.#profiles.lookup(query);
    if (!ENTRY) {
      return null;
    }
    const COUNT = this.#waiting(ENTRY.key).length;
    return { waiting: COUNT > 0, count: COUNT, capacity: ENTRY.rule.capacity };
  }
  #waiting(key) {
    return [...this.#queues.get(key) ?? []].filter((c) => !c.group && c.socket.readyState === 1);
  }
  #remove(client, reason) {
    if (!this.#clients.delete(client)) {
      return;
    }
    clearTimeout(client.timer);
    const QUEUE = this.#queues.get(client.key);
    QUEUE?.delete(client);
    if (QUEUE?.size === 0) {
      this.#queues.delete(client.key);
    }
    const SOCKET = client.socket;
    SOCKET.removeEventListener("message", client.receive);
    SOCKET.removeEventListener("error", client.leave);
    SOCKET.removeEventListener("close", client.leave);
    if (reason) {
      client.send({ type: "ended", reason });
    }
    if (SOCKET.readyState === 1) {
      SOCKET.close(1e3, reason ?? "complete");
    }
  }
  #end(client, reason) {
    if (!this.#clients.has(client)) {
      return;
    }
    if (client.group) {
      this.#finish(client.group, reason, [client]);
    } else {
      this.#remove(client, reason);
      this.#pack(client.key);
    }
  }
  #finish = (group, reason, removed) => {
    group.cancel();
    const MEMBERS = group.members;
    if (MEMBERS[0].group !== group) {
      return;
    }
    const LOST = MEMBERS.filter((c) => c.socket.readyState !== 1);
    const START = reason === "start" && !LOST.length;
    for (const MEMBER of MEMBERS) {
      MEMBER.group = null;
      if (START) {
        MEMBER.send({ type: "start", matchId: group.matchId });
        this.#remove(MEMBER);
      } else if (removed.includes(MEMBER) || LOST.includes(MEMBER)) {
        this.#remove(MEMBER, reason);
      }
    }
    if (!START) {
      this.#pack(MEMBERS[0].key);
    }
  };
  #admit(members) {
    const GROUP = new Invitation(members, this.#accept, this.#finish);
    for (const MEMBER of members) {
      clearTimeout(MEMBER.timer);
      MEMBER.offer = null;
      MEMBER.group = GROUP;
      MEMBER.send({
        ...GROUP.invite,
        role: MEMBER === members[0] ? "host" : "join"
      });
    }
  }
  #canFill(client) {
    return client.offer.members[0] === client && client.rule.allowBotFill && client.offer.members.length >= client.rule.minHumans;
  }
  #show(client) {
    const OFFER = client.offer;
    client.send({
      type: "waiting",
      count: OFFER.members.length,
      capacity: client.rule.capacity,
      leader: OFFER.members[0] === client,
      ticket: OFFER.ticket,
      canFill: this.#canFill(client)
    });
  }
  #pack(key) {
    const WAITING = this.#waiting(key);
    if (!WAITING.length) {
      return;
    }
    const CAPACITY = WAITING[0].rule.capacity;
    while (WAITING.length >= CAPACITY) {
      this.#admit(WAITING.splice(0, CAPACITY));
    }
    const PREVIOUS = WAITING[0]?.offer?.members;
    if (!WAITING.length || PREVIOUS?.length === WAITING.length && WAITING.every((c, i) => c === PREVIOUS[i])) {
      return;
    }
    const OFFER = { members: WAITING, ticket: crypto.randomUUID() };
    for (const MEMBER of WAITING) {
      if (!MEMBER.offer) {
        MEMBER.timer = setTimeout(() => this.#end(MEMBER, "queue-timeout"), this.#wait);
      }
      MEMBER.offer = OFFER;
      this.#show(MEMBER);
    }
  }
  #joinQueue(client, frame) {
    const ENTRY = this.#profiles.lookup(frame);
    if (!ENTRY) {
      this.#end(client, "invalid-queue");
      return;
    }
    const QUEUE = this.#queues.get(ENTRY.key) ?? /* @__PURE__ */ new Set();
    if (client.playerId != null && [...QUEUE].some((c) => c.playerId === client.playerId)) {
      this.#end(client, "duplicate-player");
      return;
    }
    clearTimeout(client.timer);
    Object.assign(client, ENTRY);
    QUEUE.add(client);
    this.#queues.set(ENTRY.key, QUEUE);
    this.#pack(ENTRY.key);
  }
  #fill(client, ticket) {
    const MEMBERS = client.offer.members;
    if (MEMBERS.some((c) => c.socket.readyState !== 1)) {
      this.#pack(client.key);
    } else if (ticket !== client.offer.ticket || !this.#canFill(client)) {
      this.#show(client);
    } else if (MEMBERS.length === 1) {
      client.send({ type: "solo", ticket });
      this.#remove(client);
    } else {
      this.#admit(MEMBERS);
    }
  }
  #receive(client, frame) {
    if (frame?.type === "cancel") {
      this.#end(client, "cancelled");
    } else if (!client.key) {
      if (frame?.type === "join") {
        this.#joinQueue(client, frame);
      } else {
        this.#end(client, "invalid-frame");
      }
    } else if (client.offer && frame?.type === "fill") {
      this.#fill(client, frame.ticket);
    } else if (client.group && frame?.matchId === client.group.matchId) {
      if (frame.type === "accept") {
        client.group.accept(client);
      } else {
        this.#end(client, "invalid-frame");
      }
    }
  }
  connect(socket, { playerId } = {}) {
    if (this.#closed || this.size >= this.#max) {
      socket.close(1013, "busy");
      return false;
    }
    const CLIENT = { socket, playerId };
    CLIENT.leave = () => this.#end(CLIENT, "disconnected");
    CLIENT.send = (frame) => {
      try {
        if (socket.readyState === 1 && !(socket.bufferedAmount > 262144)) {
          socket.send(JSON.stringify(frame));
          return;
        }
      } catch {
      }
      queueMicrotask(CLIENT.leave);
    };
    let packets = 0;
    CLIENT.receive = ({ data }) => {
      if (typeof data !== "string" || data.length > 2048 || ++packets > 64) {
        this.#end(CLIENT, "invalid-frame");
        return;
      }
      let frame;
      try {
        frame = JSON.parse(data);
      } catch {
        this.#end(CLIENT, "invalid-frame");
        return;
      }
      this.#receive(CLIENT, frame);
    };
    this.#clients.add(CLIENT);
    CLIENT.timer = setTimeout(() => this.#end(CLIENT, "join-timeout"), this.#join);
    socket.addEventListener("message", CLIENT.receive);
    socket.addEventListener("error", CLIENT.leave);
    socket.addEventListener("close", CLIENT.leave);
    return true;
  }
  close() {
    this.#closed = true;
    for (const CLIENT of this.#clients) {
      CLIENT.group?.cancel();
      this.#remove(CLIENT, "server-closed");
    }
  }
};
function createGroupMatchmaker(options) {
  return new GroupMatchmaker(options);
}

// modules/game-server/matchmaker.js
var KEY_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,47}$/;
var FRAME_LIMIT = 2048;
var BACKLOG_LIMIT = 256 * 1024;
var PACKET_LIMIT = 8;
function createOneToOneMatchmaker(...args) {
  return new OneToOneMatchmaker().open(...args);
}
var OneToOneMatchmaker = class {
  #maxConnections;
  #joinMs;
  #waitMs;
  #acceptMs;
  #allowed;
  #clients;
  #queues;
  #closed;
  open({ games, maxConnections = 256, joinMs = 5e3, waitMs = 9e4, acceptMs = 5e3 } = {}) {
    const OWNER = this;
    this.#maxConnections = maxConnections;
    this.#joinMs = joinMs;
    this.#waitMs = waitMs;
    this.#acceptMs = acceptMs;
    if (!Array.isArray(games) || games.length === 0 || games.some((code) => typeof code !== "string" || !KEY_PATTERN.test(code)) || ![this.#maxConnections, this.#joinMs, this.#waitMs, this.#acceptMs].every(
      (value) => Number.isSafeInteger(value) && value > 0 && value <= 2147483647
    )) {
      throw new TypeError("Invalid 1:1 matchmaking options");
    }
    this.#allowed = new Set(games);
    this.#clients = /* @__PURE__ */ new Set();
    this.#queues = /* @__PURE__ */ new Map();
    this.#closed = false;
    return {
      get size() {
        return OWNER.#clients.size;
      },
      hasWaiting: this.#hasWaiting,
      connect: this.#connect,
      close: this.#close
    };
  }
  #send(client, frame) {
    try {
      if (client.socket.readyState !== 1 || client.socket.bufferedAmount > BACKLOG_LIMIT) {
        return false;
      }
      client.socket.send(JSON.stringify(frame));
      return true;
    } catch {
      return false;
    }
  }
  #remove(client) {
    this.#clients.delete(client);
    clearTimeout(client.timer);
    const QUEUE = this.#queues.get(client.key);
    QUEUE?.delete(client);
    if (QUEUE?.size === 0) {
      this.#queues.delete(client.key);
    }
    client.socket.removeEventListener("message", client.onMessage);
    client.socket.removeEventListener("close", client.onClose);
    client.socket.removeEventListener("error", client.onClose);
  }
  #end(client, result) {
    if (!this.#clients.has(client)) {
      return;
    }
    const OTHER = client.peer?.other;
    this.#remove(client);
    if (result !== "complete") {
      this.#send(client, { type: "ended", reason: result });
    }
    try {
      client.socket.close(1e3, result);
    } catch {
    }
    if (OTHER && this.#clients.has(OTHER)) {
      this.#end(OTHER, result === "complete" ? "complete" : "peer-left");
    }
  }
  #deadline(client, ms, reason) {
    clearTimeout(client.timer);
    client.timer = setTimeout(() => this.#end(client, reason), ms);
  }
  #queueKey({ gameCode, version, mode = "default" }) {
    if (!this.#allowed.has(gameCode) || typeof version !== "string" || !version.trim() || version.length > 64 || typeof mode !== "string" || !KEY_PATTERN.test(mode)) {
      return null;
    }
    return JSON.stringify([gameCode, version, mode]);
  }
  #queue(client, frame) {
    const KEY2 = this.#queueKey(frame);
    if (!KEY2) {
      this.#end(client, "invalid-queue");
      return;
    }
    client.key = KEY2;
    let waiting = this.#queues.get(KEY2);
    if (!waiting) {
      waiting = /* @__PURE__ */ new Set();
      this.#queues.set(KEY2, waiting);
    }
    for (const CANDIDATE of waiting) {
      if (CANDIDATE.socket.readyState !== 1) {
        this.#remove(CANDIDATE);
        continue;
      }
      if (CANDIDATE.playerId != null && CANDIDATE.playerId === client.playerId) {
        this.#end(client, "duplicate-player");
        return;
      }
      waiting.delete(CANDIDATE);
      if (waiting.size === 0) {
        this.#queues.delete(KEY2);
      }
      const MATCH_ID = crypto.randomUUID();
      const ROOM_CODE = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1e4).padStart(4, "0");
      const INVITE = { matchId: MATCH_ID, roomCode: ROOM_CODE, namespace: `${frame.gameCode}:match:${MATCH_ID}` };
      CANDIDATE.peer = { other: client, role: "host", invite: INVITE };
      client.peer = { other: CANDIDATE, role: "join", invite: INVITE };
      for (const MEMBER of [CANDIDATE, client]) {
        this.#deadline(MEMBER, this.#acceptMs, "accept-timeout");
        if (!this.#send(MEMBER, {
          type: "matched",
          ...INVITE,
          role: MEMBER.peer.role
        })) {
          this.#end(MEMBER, "peer-left");
          return;
        }
      }
      return;
    }
    this.#queues.set(KEY2, waiting);
    waiting.add(client);
    this.#deadline(client, this.#waitMs, "queue-timeout");
    if (!this.#send(client, { type: "queued" })) {
      this.#end(client, "queue-closed");
    }
  }
  #receive(client, data) {
    if (!this.#clients.has(client)) {
      return;
    }
    if (typeof data !== "string" || data.length > FRAME_LIMIT || ++client.packets > PACKET_LIMIT) {
      this.#end(client, "invalid-frame");
      return;
    }
    let frame;
    try {
      frame = JSON.parse(data);
    } catch {
      this.#end(client, "invalid-frame");
      return;
    }
    if (frame?.type === "cancel") {
      this.#end(client, "cancelled");
    } else if (!client.key && frame?.type === "join") {
      this.#queue(client, frame);
    } else if (client.peer && frame?.type === "accept" && frame.matchId === client.peer.invite.matchId) {
      client.ready = true;
      if (client.peer.other.ready) {
        const OTHER = client.peer.other;
        if (client.socket.readyState !== 1 || OTHER.socket.readyState !== 1) {
          this.#end(client, "peer-left");
          return;
        }
        for (const MEMBER of [OTHER, client]) {
          if (!this.#send(MEMBER, { type: "start", matchId: MEMBER.peer.invite.matchId })) {
            this.#end(MEMBER, "peer-left");
            return;
          }
        }
        this.#end(client, "complete");
      }
    } else {
      this.#end(client, "invalid-frame");
    }
  }
  #hasWaiting = (queue) => {
    const KEY2 = this.#queueKey(queue);
    if (!KEY2) {
      return null;
    }
    for (const CLIENT of this.#queues.get(KEY2) ?? []) {
      if (CLIENT.socket.readyState === 1) {
        return true;
      }
    }
    return false;
  };
  #connect = (socket, { playerId } = {}) => {
    if (this.#closed || this.#clients.size >= this.#maxConnections) {
      this.#send({ socket }, { type: "ended", reason: "busy" });
      socket.close(1e3, "busy");
      return false;
    }
    const CLIENT = { socket, playerId, packets: 0 };
    CLIENT.onMessage = (event) => this.#receive(CLIENT, event.data);
    CLIENT.onClose = () => this.#end(CLIENT, "queue-closed");
    this.#clients.add(CLIENT);
    socket.addEventListener("message", CLIENT.onMessage);
    socket.addEventListener("close", CLIENT.onClose);
    socket.addEventListener("error", CLIENT.onClose);
    this.#deadline(CLIENT, this.#joinMs, "join-timeout");
    return true;
  };
  #close = () => {
    this.#closed = true;
    for (const CLIENT of this.#clients) {
      this.#end(CLIENT, "server-closed");
    }
  };
};

// modules/game-server/exact-room-cutover.js
var ExactRoomCutover = class {
  #port;
  #now;
  #nonce;
  #timeout;
  #state = { phase: "open" };
  constructor({ port, now, nonce, timeoutMs = 1e3 }) {
    if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || typeof now !== "function" || typeof nonce !== "function" || ["readOwner", "sendChallenge", "proveTerminal", "fenceOwner", "prepareSuccessor"].some(
      (key) => typeof port?.[key] !== "function"
    )) {
      throw new TypeError("Invalid exact room cutover capabilities");
    }
    this.#port = port;
    this.#now = now;
    this.#nonce = nonce;
    this.#timeout = timeoutMs;
  }
  get phase() {
    return this.#state.phase;
  }
  request() {
    if (this.#state.phase !== "open") {
      return false;
    }
    const OWNER = this.#port.readOwner();
    if (!OWNER || OWNER.identity == null || !OWNER.roomId || typeof OWNER.roomId !== "string" || !Number.isSafeInteger(OWNER.epoch) || OWNER.epoch < 0) {
      return false;
    }
    const NONCE = this.#nonce();
    if (typeof NONCE !== "string" || !NONCE) {
      return false;
    }
    const CHALLENGE = Object.freeze({ roomId: OWNER.roomId, epoch: OWNER.epoch, nonce: NONCE });
    this.#state = { phase: "requested", owner: OWNER, challenge: CHALLENGE, until: this.#now() + this.#timeout };
    if (!this.#port.sendChallenge(OWNER, CHALLENGE)) {
      this.#state = { phase: "open" };
      return false;
    }
    return CHALLENGE;
  }
  expire() {
    const STATE = this.#state;
    if (STATE.phase !== "requested" || this.#now() < STATE.until) {
      return false;
    }
    this.#state = { phase: "failed-closed" };
    this.#port.fenceOwner(STATE.owner);
    return true;
  }
  accept(sender, closure) {
    if (this.expire()) {
      return null;
    }
    const STATE = this.#state;
    if (STATE.phase !== "requested") {
      return null;
    }
    const { owner: OWNER, challenge: CHALLENGE } = STATE;
    const CURRENT = this.#port.readOwner();
    if (sender !== OWNER.identity || CURRENT?.identity !== OWNER.identity || CURRENT.epoch !== OWNER.epoch || CURRENT.roomId !== OWNER.roomId || closure?.roomId !== CHALLENGE.roomId || closure.epoch !== CHALLENGE.epoch || closure.nonce !== CHALLENGE.nonce || !Number.isSafeInteger(closure.through) || closure.through < 0) {
      return null;
    }
    const PROOF = this.#port.proveTerminal(OWNER, closure);
    if (!PROOF || !this.#port.fenceOwner(OWNER)) {
      return null;
    }
    const BOUNDARY = Object.freeze({ roomId: OWNER.roomId, epoch: OWNER.epoch, through: closure.through });
    this.#state = { phase: "frozen", boundary: BOUNDARY, proof: PROOF, until: this.#now() + this.#timeout };
    return BOUNDARY;
  }
  async resume(nextEpoch) {
    const STATE = this.#state;
    if (STATE.phase !== "frozen" || !Number.isSafeInteger(nextEpoch) || nextEpoch <= STATE.boundary.epoch) {
      return Object.freeze({ status: "unavailable" });
    }
    this.#state = { phase: "restoring" };
    const CONTROLLER = new AbortController();
    const REMAINING = STATE.until - this.#now();
    let timer;
    let prepared;
    try {
      if (REMAINING <= 0) {
        throw new Error("Room cutover deadline elapsed");
      }
      const CANDIDATE = Promise.resolve(
        this.#port.prepareSuccessor(STATE.boundary, nextEpoch, STATE.proof, CONTROLLER.signal)
      ).then((candidate) => {
        if (CONTROLLER.signal.aborted) {
          candidate?.abort?.();
          return null;
        }
        prepared = candidate;
        return candidate;
      });
      const DEADLINE = new Promise((resolve) => {
        timer = setTimeout(() => resolve(null), REMAINING);
      });
      const READY = await Promise.race([CANDIDATE, DEADLINE]);
      if (!READY || this.#now() >= STATE.until || READY.publish() !== true) {
        throw new Error("Room cutover could not publish an exact successor");
      }
      this.#state = { phase: "resumed" };
      return Object.freeze({ status: "resumed", epoch: nextEpoch, boundary: STATE.boundary });
    } catch {
      CONTROLLER.abort();
      try {
        prepared?.abort?.();
      } catch {
      }
      this.#state = { phase: "failed-closed" };
      return Object.freeze({ status: "failed-closed" });
    } finally {
      clearTimeout(timer);
    }
  }
};

// modules/game-server/mesh-identity.js
var MeshIdentityRules = class _MeshIdentityRules {
  static identifier(value) {
    return typeof value === "string" && value.length > 0 && value.length <= 128;
  }
  static validBinding(data) {
    return _MeshIdentityRules.identifier(data?.controlSeat) && _MeshIdentityRules.identifier(data?.playerId) && Number.isSafeInteger(data?.index) && data.index >= 0 && data.index < 256 && Number.isSafeInteger(data?.connection) && data.connection > 0 && Number.isSafeInteger(data.activeAt) && data.activeAt >= 0;
  }
  /** 인증된 제어 소켓과 시뮬레이션 좌석을 방 단위로 연결하고 같은 세대의 RTC 협상만 전달합니다. */
  static createMeshIdentity(options) {
    return new MeshIdentity(options);
  }
};
var CREATE_MESH_IDENTITY = MeshIdentityRules.createMeshIdentity;
var SIGNAL_MAX = 65536;
var SIGNALS = /* @__PURE__ */ new Set(["offer", "answer", "ice", "bye"]);
var MeshIdentity = class {
  #authority;
  #roomId;
  #authSeat;
  #socketForSeat;
  #send;
  #signalType;
  #epoch = null;
  #bindings = /* @__PURE__ */ new Map();
  constructor({ authority, roomId, authSeat, socketForSeat, send, signalType = "mesh-signal" }) {
    this.#authority = authority;
    this.#roomId = roomId;
    this.#authSeat = authSeat;
    this.#socketForSeat = socketForSeat;
    this.#send = send;
    this.#signalType = signalType;
  }
  #current() {
    const OWNER = this.#authority();
    if (!OWNER || OWNER.roomId !== this.#roomId || !Number.isSafeInteger(OWNER.epoch) || OWNER.epoch < 1 || this.#epoch !== null && OWNER.epoch < this.#epoch) {
      return null;
    }
    if (OWNER.epoch !== this.#epoch) {
      this.#bindings.clear();
      this.#epoch = OWNER.epoch;
    }
    return OWNER;
  }
  bind(ownerSocket, packet) {
    const ACTIVE = this.#current();
    if (!ACTIVE || ACTIVE.socket !== ownerSocket || packet?.roomId !== this.#roomId || packet.epoch !== this.#epoch || !MeshIdentityRules.validBinding(packet.binding)) {
      return false;
    }
    const NEXT = packet.binding;
    if (this.#authSeat(this.#socketForSeat(NEXT.controlSeat)) !== NEXT.controlSeat) {
      return false;
    }
    const OLD = this.#bindings.get(NEXT.controlSeat);
    if (OLD && (NEXT.connection <= OLD.connection || NEXT.playerId !== OLD.playerId || NEXT.index !== OLD.index)) {
      return false;
    }
    for (const ENTRY of this.#bindings.values()) {
      if (ENTRY.controlSeat !== NEXT.controlSeat && (ENTRY.playerId === NEXT.playerId || ENTRY.index === NEXT.index)) {
        return false;
      }
    }
    this.#bindings.set(
      NEXT.controlSeat,
      Object.freeze({
        controlSeat: NEXT.controlSeat,
        playerId: NEXT.playerId,
        index: NEXT.index,
        connection: NEXT.connection,
        activeAt: NEXT.activeAt,
        active: true
      })
    );
    return true;
  }
  signal(socket, packet) {
    if (!this.#current() || packet?.roomId !== this.#roomId || packet.epoch !== this.#epoch || !SIGNALS.has(packet.message?.type) || !MeshIdentityRules.identifier(packet.to)) {
      return false;
    }
    const FROM = this.#authSeat(socket);
    const SOURCE = this.#bindings.get(FROM);
    const DESTINATION = this.#bindings.get(packet.to);
    if (!SOURCE?.active || !DESTINATION?.active || SOURCE === DESTINATION || this.#socketForSeat(FROM) !== socket || SOURCE.connection !== packet.fromConnection || DESTINATION.connection !== packet.toConnection || packet.message.type === "offer" && SOURCE.index >= DESTINATION.index || packet.message.type === "answer" && SOURCE.index <= DESTINATION.index || JSON.stringify(packet.message).length > SIGNAL_MAX) {
      return false;
    }
    const TARGET = this.#socketForSeat(DESTINATION.controlSeat);
    if (!TARGET || this.#authSeat(TARGET) !== DESTINATION.controlSeat) {
      return false;
    }
    return this.#send(TARGET, {
      type: this.#signalType,
      roomId: this.#roomId,
      epoch: this.#epoch,
      from: SOURCE.controlSeat,
      to: DESTINATION.controlSeat,
      fromConnection: SOURCE.connection,
      toConnection: DESTINATION.connection,
      message: packet.message
    });
  }
  unbind(socket, connection) {
    if (!this.#current()) {
      return false;
    }
    const SEAT = this.#authSeat(socket);
    const ENTRY = this.#bindings.get(SEAT);
    if (!ENTRY || ENTRY.connection !== connection || this.#socketForSeat(SEAT) !== socket) {
      return false;
    }
    this.#bindings.set(SEAT, Object.freeze({ ...ENTRY, active: false }));
    return true;
  }
  snapshot() {
    return this.#current() ? [...this.#bindings.values()].filter((entry) => entry.active).sort((a, b) => a.index - b.index) : [];
  }
};

// modules/game-server/party-chain.js
function createPartyChains(options, ...args) {
  return new PartyChains(options, ...args);
}
var PartyChains = class {
  #capacity;
  #chains;
  constructor({ capacity }) {
    this.#capacity = capacity;
    if (!Number.isSafeInteger(this.#capacity) || this.#capacity < 2) {
      throw new RangeError("Party capacity must be at least two");
    }
    this.#chains = /* @__PURE__ */ new Map();
    this.members = this.#members;
    this.canConnect = this.#canConnect;
    this.connect = this.#connect;
    this.leave = this.#leave;
    this.dissolve = this.#dissolve;
  }
  #valid(id) {
    return typeof id === "string" && id.length > 0;
  }
  #members = (id) => {
    if (!this.#valid(id)) {
      throw new TypeError("Expected a nonempty player ID");
    }
    return this.#chains.get(id) ?? Object.freeze([id]);
  };
  #bind(ids) {
    Object.freeze(ids);
    for (const ID of ids) {
      this.#chains.set(ID, ids);
    }
  }
  #endpoint(ids, id) {
    return ids[0] === id || ids.at(-1) === id;
  }
  #canConnect = (a, b) => {
    if (!this.#valid(a) || !this.#valid(b) || a === b) {
      return false;
    }
    const LEFT = this.#members(a);
    const RIGHT = this.#members(b);
    return LEFT !== RIGHT && LEFT.length + RIGHT.length <= this.#capacity && this.#endpoint(LEFT, a) && this.#endpoint(RIGHT, b);
  };
  #dissolve = (id) => {
    const PARTY = this.#chains.get(id);
    if (!PARTY) {
      return false;
    }
    for (const MEMBER of PARTY) {
      this.#chains.delete(MEMBER);
    }
    return true;
  };
  #connect = (a, b) => {
    if (!this.#canConnect(a, b)) {
      return false;
    }
    const LEFT = this.#members(a);
    const RIGHT = this.#members(b);
    this.#bind([
      ...LEFT.at(-1) === a ? LEFT : LEFT.toReversed(),
      ...RIGHT[0] === b ? RIGHT : RIGHT.toReversed()
    ]);
    return true;
  };
  #leave = (id) => {
    const PARTY = this.#chains.get(id);
    if (!PARTY) {
      return false;
    }
    if (PARTY.length === 2) {
      return this.#dissolve(id);
    }
    this.#chains.delete(id);
    this.#bind(PARTY.filter((member) => member !== id));
    return true;
  };
};

// modules/game-server/ready-room.js
function createReadyRoom(options, ...args) {
  return new ReadyRoom(options, ...args);
}
var ReadyRoom = class {
  #countdownMs;
  #now;
  #members;
  #ready;
  #deadlineMs;
  #started;
  constructor({ members, countdownMs = 3e3, now = Date.now }) {
    this.#countdownMs = countdownMs;
    this.#now = now;
    if (!Array.isArray(members) || !members.length || members.some((id) => typeof id !== "string" || !id.trim())) {
      throw new TypeError("Expected non-empty member IDs");
    }
    this.#members = new Set(members);
    if (this.#members.size !== members.length || this.#members.has(void 0)) {
      throw new TypeError("Expected unique member IDs");
    }
    if (!Number.isFinite(this.#countdownMs) || this.#countdownMs < 0 || typeof this.#now !== "function") {
      throw new TypeError("Invalid readiness clock");
    }
    this.#ready = /* @__PURE__ */ new Set();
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
    this.#deadlineMs = !this.#started && this.#members.size >= 2 && this.#ready.size === this.#members.size ? (0, this.#now)() + this.#countdownMs : null;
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
      remainingMs: this.#deadlineMs === null ? null : Math.max(0, this.#deadlineMs - (0, this.#now)())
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
};

// modules/game-server/room-profile.js
var RoomProfile = class {
  /** Resolve an unambiguous provider-owned ROOM. Gaps explicitly deny entry. */
  static selectRoomProfile(rooms, count) {
    if (!Array.isArray(rooms) || !Number.isSafeInteger(count) || count < 1) {
      return null;
    }
    let match = null;
    const RANGES = [];
    for (const ROOM of rooms) {
      if (!ROOM || typeof ROOM !== "object") {
        return null;
      }
      const { minPlayers: MIN, maxPlayers: MAX, actions: ACTIONS, startAction: START_ACTION } = ROOM;
      if (!Number.isSafeInteger(MIN) || !Number.isSafeInteger(MAX) || MIN < 1 || MAX < MIN || RANGES.some(([lo, hi]) => MIN <= hi && MAX >= lo) || !Array.isArray(ACTIONS) || !ACTIONS.length || new Set(ACTIONS).size !== ACTIONS.length || ACTIONS.some((id) => typeof id !== "string" || id === "exit" || !IDENTIFIER.test(id))) {
        return null;
      }
      if (ACTIONS.includes("ready")) {
        if (MIN < 2 || typeof START_ACTION !== "string" || !IDENTIFIER.test(START_ACTION) || START_ACTION === "exit" || ACTIONS.includes(START_ACTION)) {
          return null;
        }
      } else if (START_ACTION !== void 0) {
        return null;
      }
      RANGES.push([MIN, MAX]);
      if (count >= MIN && count <= MAX) {
        match = ROOM;
      }
    }
    return match;
  }
};
var SELECT_ROOM_PROFILE = RoomProfile.selectRoomProfile;
var IDENTIFIER = /^[a-z][a-z0-9-]{0,47}$/u;

// modules/game-server/index.js
function createAuthoritativeSession(options, ...args) {
  return new AuthoritativeSession().open(options, ...args);
}
var AuthoritativeSession = class {
  #world;
  #createInput;
  #mergeInput;
  #resetInput;
  #consumeInput;
  #inputTimeoutMs;
  #participants;
  #inputs;
  #disposed;
  open({ world, createInput, mergeInput, resetInput, consumeInput, inputTimeoutMs = 500 }) {
    const OWNER = this;
    this.#world = world;
    this.#createInput = createInput;
    this.#mergeInput = mergeInput;
    this.#resetInput = resetInput;
    this.#consumeInput = consumeInput;
    this.#inputTimeoutMs = inputTimeoutMs;
    if (!Number.isFinite(this.#inputTimeoutMs) || this.#inputTimeoutMs < 0) {
      throw new RangeError("inputTimeoutMs must be a non-negative finite number");
    }
    this.#participants = /* @__PURE__ */ new Map();
    this.#inputs = /* @__PURE__ */ new Map();
    this.#disposed = false;
    return {
      get size() {
        return OWNER.#participants.size;
      },
      join: this.#join,
      leave: this.#leave,
      receive: this.#receive,
      lastReceivedAt: this.#lastReceivedAt,
      step: this.#step,
      snapshot: this.#snapshot,
      dispose: this.#dispose
    };
  }
  #join = (id, nowMs) => {
    if (this.#disposed || this.#participants.has(id)) {
      return false;
    }
    const INPUT = (0, this.#createInput)();
    this.#world.join(id);
    this.#participants.set(id, { receivedSeq: -1, ackSeq: -1, receivedAt: nowMs });
    this.#inputs.set(id, INPUT);
    return true;
  };
  #leave = (id) => {
    if (!this.#participants.has(id)) {
      return false;
    }
    this.#world.leave(id);
    this.#participants.delete(id);
    this.#inputs.delete(id);
    return true;
  };
  #receive = (id, seq, packet, nowMs) => {
    const PARTICIPANT = this.#participants.get(id);
    if (!PARTICIPANT || !Number.isSafeInteger(seq) || seq <= PARTICIPANT.receivedSeq) {
      return false;
    }
    (0, this.#mergeInput)(this.#inputs.get(id), packet);
    PARTICIPANT.receivedSeq = seq;
    PARTICIPANT.receivedAt = nowMs;
    return true;
  };
  #lastReceivedAt = (id) => {
    return this.#participants.get(id)?.receivedAt;
  };
  #step = (nowMs) => {
    if (this.#participants.size === 0) {
      return;
    }
    for (const [ID, PARTICIPANT] of this.#participants) {
      if (nowMs - PARTICIPANT.receivedAt > this.#inputTimeoutMs) {
        (0, this.#resetInput)(this.#inputs.get(ID));
      }
    }
    this.#world.tick(this.#inputs);
    for (const [ID, PARTICIPANT] of this.#participants) {
      PARTICIPANT.ackSeq = PARTICIPANT.receivedSeq;
      (0, this.#consumeInput)(this.#inputs.get(ID));
    }
  };
  #snapshot = (id) => {
    const PARTICIPANT = this.#participants.get(id);
    if (!PARTICIPANT) {
      return null;
    }
    const SNAPSHOT = this.#world.snapshot(id);
    return SNAPSHOT == null ? null : { snapshot: SNAPSHOT, ackSeq: PARTICIPANT.ackSeq };
  };
  #dispose = () => {
    if (this.#disposed) {
      return;
    }
    this.#disposed = true;
    this.#participants.clear();
    this.#inputs.clear();
    this.#world.dispose();
  };
};
export {
  ExactRoomCutover,
  createAuthoritativeSession,
  createChannelDirectory,
  CREATE_CHANNEL_SEATS as createChannelSeats,
  createGroupMatchmaker,
  createMemoryChannelInstance,
  CREATE_MESH_IDENTITY as createMeshIdentity,
  createOneToOneMatchmaker,
  createPartyChains,
  createReadyRoom,
  createRelayRuntime,
  createStarRelayClock,
  RESTORE_CHANNEL_SEATS as restoreChannelSeats,
  SELECT_ROOM_PROFILE as selectRoomProfile
};
