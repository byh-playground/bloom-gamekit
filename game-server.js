// modules/simloop/deadline.js
function createDeadlineScheduler({
  getIntervalMs,
  getDeadlineMs,
  pulse,
  maxBacklogTicks = 8,
  now = () => performance.now(),
  setTimer = setTimeout,
  clearTimer = clearTimeout,
  onGap
} = {}) {
  if (getDeadlineMs !== void 0) {
    if (getIntervalMs !== void 0) {
      throw new TypeError("choose getDeadlineMs or getIntervalMs");
    }
    return ownedDeadline({
      getDeadlineMs,
      pulse,
      now,
      setTimer,
      clearTimer
    });
  }
  if (typeof getIntervalMs !== "function") {
    throw new TypeError("getIntervalMs must be a function");
  }
  if (typeof pulse !== "function") {
    throw new TypeError("pulse must be a function");
  }
  if (!Number.isSafeInteger(maxBacklogTicks) || maxBacklogTicks < 1) {
    throw new RangeError("maxBacklogTicks must be a positive safe integer");
  }
  if (typeof now !== "function") {
    throw new TypeError("now must be a function");
  }
  if (typeof setTimer !== "function") {
    throw new TypeError("setTimer must be a function");
  }
  if (typeof clearTimer !== "function") {
    throw new TypeError("clearTimer must be a function");
  }
  if (onGap !== void 0 && typeof onGap !== "function") {
    throw new TypeError("onGap must be a function");
  }
  let active = false;
  let timerPending = false;
  let timerHandle;
  let generation = 0;
  let intervalMs;
  let deadline = null;
  let lastPulseAt = null;
  let lastNow = null;
  let dispatchingWake = false;
  const READ_NOW = () => {
    const VALUE = now();
    if (!Number.isFinite(VALUE)) {
      throw new RangeError("now() must return a finite timestamp");
    }
    if (lastNow !== null && VALUE < lastNow) {
      throw new RangeError("now() must be monotonic");
    }
    lastNow = VALUE;
    return VALUE;
  };
  const READ_INTERVAL = () => {
    const VALUE = getIntervalMs();
    if (!Number.isFinite(VALUE) || VALUE <= 0) {
      throw new RangeError("getIntervalMs() must return a positive finite interval");
    }
    return VALUE;
  };
  const CLEAR_PENDING_TIMER = () => {
    if (!timerPending) {
      return;
    }
    timerPending = false;
    clearTimer(timerHandle);
    timerHandle = void 0;
  };
  let arm;
  const DISPATCH_REGULAR = (token) => {
    if (!active || token !== generation) {
      return;
    }
    timerPending = false;
    timerHandle = void 0;
    const TIMESTAMP = READ_NOW();
    if (TIMESTAMP < deadline) {
      arm(token);
      return;
    }
    const INTERVAL = intervalMs;
    const LATENESS = TIMESTAMP - deadline;
    if (!Number.isFinite(LATENESS)) {
      throw new RangeError("clock gap is outside the supported range");
    }
    const DUE = Math.floor(LATENESS / INTERVAL) + 1;
    const ELAPSED_MS = lastPulseAt === null ? INTERVAL : TIMESTAMP - lastPulseAt;
    const MAX_GAP_MS = INTERVAL * maxBacklogTicks;
    if (ELAPSED_MS > MAX_GAP_MS) {
      const DROPPED_TICKS = Math.max(0, DUE - 1);
      deadline = TIMESTAMP + INTERVAL;
      if (!Number.isFinite(deadline)) {
        throw new RangeError("next deadline is outside the supported range");
      }
      lastPulseAt = TIMESTAMP;
      onGap?.({
        elapsedMs: ELAPSED_MS,
        droppedTicks: DROPPED_TICKS,
        timestamp: TIMESTAMP,
        scheduledAtMs: TIMESTAMP
      });
      if (!active || token !== generation) {
        return;
      }
      pulse(TIMESTAMP, {
        due: 1,
        scheduledAtMs: TIMESTAMP
      });
    } else {
      const SCHEDULED_AT_MS = deadline;
      deadline += DUE * INTERVAL;
      if (!Number.isFinite(deadline)) {
        throw new RangeError("next deadline is outside the supported range");
      }
      lastPulseAt = TIMESTAMP;
      pulse(TIMESTAMP, {
        due: DUE,
        scheduledAtMs: SCHEDULED_AT_MS
      });
    }
    if (active && token === generation) {
      arm(token);
    }
  };
  arm = (token) => {
    if (!active || token !== generation || timerPending) {
      return;
    }
    const TIMESTAMP = READ_NOW();
    const DELAY = Math.max(0, deadline - TIMESTAMP);
    timerPending = true;
    timerHandle = setTimer(() => DISPATCH_REGULAR(token), DELAY);
  };
  const REBASE = (timestampMs) => {
    const TIMESTAMP = timestampMs === void 0 ? READ_NOW() : timestampMs;
    if (!Number.isFinite(TIMESTAMP)) {
      throw new RangeError("rebase timestamp must be finite");
    }
    if (lastNow !== null && TIMESTAMP < lastNow) {
      throw new RangeError("rebase timestamp must be monotonic");
    }
    lastNow = TIMESTAMP;
    intervalMs = READ_INTERVAL();
    deadline = TIMESTAMP + intervalMs;
    if (!Number.isFinite(deadline)) {
      throw new RangeError("next deadline is outside the supported range");
    }
    lastPulseAt = TIMESTAMP;
    generation += 1;
    CLEAR_PENDING_TIMER();
    if (active) {
      arm(generation);
    }
  };
  const STOP = () => {
    generation += 1;
    active = false;
    deadline = null;
    lastPulseAt = null;
    CLEAR_PENDING_TIMER();
  };
  const START = () => {
    if (active) {
      return;
    }
    const TIMESTAMP = READ_NOW();
    intervalMs = READ_INTERVAL();
    deadline = TIMESTAMP + intervalMs;
    if (!Number.isFinite(deadline)) {
      throw new RangeError("next deadline is outside the supported range");
    }
    lastPulseAt = TIMESTAMP;
    active = true;
    generation += 1;
    arm(generation);
  };
  const WAKE = () => {
    if (!active || dispatchingWake) {
      return;
    }
    const TIMESTAMP = READ_NOW();
    lastPulseAt = TIMESTAMP;
    dispatchingWake = true;
    try {
      pulse(TIMESTAMP, {
        due: 0,
        scheduledAtMs: null
      });
    } finally {
      dispatchingWake = false;
    }
  };
  return {
    start: START,
    stop: STOP,
    wake: WAKE,
    rebase: REBASE,
    get running() {
      return active;
    },
    get deadlineMs() {
      return deadline;
    }
  };
}
function ownedDeadline({ getDeadlineMs, pulse, now, setTimer, clearTimer }) {
  for (const CALLBACK of [getDeadlineMs, pulse, now, setTimer, clearTimer]) {
    if (typeof CALLBACK !== "function") {
      throw new TypeError("deadline callback");
    }
  }
  let active = false;
  let handle;
  let generation = 0;
  let deadline = null;
  let last = -Infinity;
  let dispatching = false;
  const READ_NOW = () => {
    const T = now();
    if (!Number.isFinite(T) || T < last) {
      throw new RangeError("now must be finite and monotonic");
    }
    last = T;
    return T;
  };
  const CLEAR = () => {
    if (handle !== void 0) {
      clearTimer(handle);
    }
    handle = void 0;
  };
  const ARM = () => {
    if (!active) {
      return;
    }
    CLEAR();
    const T = READ_NOW(), NEXT = getDeadlineMs();
    if (NEXT !== null && !Number.isFinite(NEXT)) {
      throw new RangeError("deadline must be finite or null");
    }
    deadline = NEXT ?? T;
    const TOKEN = generation;
    handle = setTimer(
      () => {
        if (!active || TOKEN !== generation) {
          return;
        }
        handle = void 0;
        const AT = READ_NOW();
        if (AT < deadline) {
          ARM();
          return;
        }
        dispatching = true;
        try {
          pulse(AT, {
            due: 0,
            scheduledAtMs: deadline
          });
        } finally {
          dispatching = false;
          if (active && TOKEN === generation) {
            ARM();
          }
        }
      },
      Math.max(1, deadline - T)
    );
  };
  return {
    start() {
      if (active) {
        return;
      }
      active = true;
      generation++;
      ARM();
    },
    stop() {
      active = false;
      generation++;
      CLEAR();
      deadline = null;
    },
    rebase() {
      generation++;
      if (active) {
        ARM();
      }
    },
    wake() {
      if (!active || dispatching) {
        return;
      }
      dispatching = true;
      try {
        pulse(READ_NOW(), {
          due: 0,
          scheduledAtMs: null
        });
      } finally {
        dispatching = false;
        ARM();
      }
    },
    get running() {
      return active;
    },
    get deadlineMs() {
      return deadline;
    }
  };
}

// modules/game-server/star-relay-clock.js
function createStarRelayClock({ tickRate, inputRelayHz = tickRate * 2 } = {}) {
  if (!Number.isSafeInteger(tickRate) || tickRate < 1 || tickRate > 240 || !Number.isSafeInteger(inputRelayHz) || inputRelayHz > 1e3 || inputRelayHz < tickRate || inputRelayHz % tickRate !== 0) {
    throw new RangeError("The input relay rate must be a positive integer multiple of tickRate");
  }
  const PULSES_PER_TICK = inputRelayHz / tickRate;
  const INTERVAL_MS = 1e3 / inputRelayHz;
  return Object.freeze({
    sealHz: tickRate,
    inputRelayHz,
    tickMs: INTERVAL_MS,
    schedule(pulse) {
      const DEADLINE = createDeadlineScheduler({
        getIntervalMs: () => INTERVAL_MS,
        pulse: (_now, { due }) => pulse(due)
      });
      DEADLINE.start();
      return DEADLINE;
    },
    cancel(deadline) {
      deadline.stop();
    },
    createPulse({ forwardInputs, sealTick } = {}) {
      if (typeof forwardInputs !== "function" || typeof sealTick !== "function") {
        throw new TypeError("Star relay pulse needs forwardInputs and sealTick callbacks");
      }
      let phase = 0;
      return function pulse(due = 1) {
        if (!Number.isSafeInteger(due) || due < 1) {
          throw new RangeError("Relay pulse due must be a positive safe integer");
        }
        forwardInputs();
        const PULSES = phase + due % PULSES_PER_TICK;
        const SEALS = Math.floor(due / PULSES_PER_TICK) + Math.floor(PULSES / PULSES_PER_TICK);
        phase = PULSES % PULSES_PER_TICK;
        for (let i = 0; i < SEALS; i++) {
          sealTick();
        }
      };
    }
  });
}

// modules/game-server/relay-runtime.js
function createRelayRuntime({
  createCore,
  tickMs,
  onError = () => {
  },
  schedule = setInterval,
  cancel = clearInterval
} = {}) {
  if (typeof createCore !== "function" || !Number.isFinite(tickMs) || tickMs <= 0) {
    throw new TypeError("Invalid relay runtime options");
  }
  let core = null;
  let timer = null;
  let closed = false;
  function stopTimer() {
    if (timer !== null) {
      cancel(timer);
      timer = null;
    }
  }
  function report(error) {
    try {
      onError(error);
    } catch {
    }
  }
  function release() {
    stopTimer();
    const OLD = core;
    core = null;
    try {
      OLD?.close();
    } catch (error) {
      report(error);
    }
  }
  function pulse(due) {
    try {
      if (due === void 0) {
        core.pulse();
      } else {
        if (!Number.isSafeInteger(due) || due < 1) {
          throw new RangeError("Relay pulse due must be a positive safe integer");
        }
        core.pulse(due);
      }
      if (!core.size) {
        stopTimer();
      }
    } catch (error) {
      release();
      report(error);
    }
  }
  function getCore() {
    if (closed) {
      throw new Error("Relay closed");
    }
    if (!core) {
      core = createCore();
    }
    return core;
  }
  return {
    connect(socket) {
      const CORE = getCore();
      try {
        const CONNECTED = CORE.connect(socket);
        if (CORE.size && timer === null) {
          timer = schedule(pulse, tickMs);
        }
        return CONNECTED;
      } catch (error) {
        release();
        report(error);
        throw error;
      }
    },
    inspect: getCore,
    close() {
      closed = true;
      release();
    }
  };
}

// modules/game-server/channel-pool.js
function createChannelSeats(options) {
  return createSeats(options);
}
function assertPartySize(size) {
  if (!Number.isSafeInteger(size) || size < 2) {
    throw new RangeError("A party must contain at least two players");
  }
}
function createSeats({ capacity, reservationMs = 12e3, reconnectMs = 3e4, now = Date.now, token = () => crypto.randomUUID() }, entries = []) {
  if (!Number.isSafeInteger(capacity) || capacity < 1 || !Number.isFinite(reservationMs) || reservationMs <= 0 || !Number.isFinite(reconnectMs) || reconnectMs < 0) {
    throw new RangeError("Invalid channel seat options");
  }
  const SEATS = new Map(entries);
  function sweep(at) {
    for (const [KEY, SEAT] of SEATS) {
      if (SEAT.expiresAt <= at) {
        SEATS.delete(KEY);
      }
    }
  }
  function reserveParty(size) {
    assertPartySize(size);
    const AT = now();
    sweep(AT);
    if (size > capacity - SEATS.size) {
      return null;
    }
    const TICKETS = /* @__PURE__ */ new Set();
    for (let i = 0; i < size; i++) {
      const TICKET = token();
      if (!validSeatToken(TICKET) || SEATS.has(TICKET) || TICKETS.has(TICKET)) {
        throw new Error("Invalid or duplicate seat ticket");
      }
      TICKETS.add(TICKET);
    }
    const EXPIRES_AT = AT + reservationMs;
    for (const TICKET of TICKETS) {
      SEATS.set(TICKET, { phase: "reserved", expiresAt: EXPIRES_AT });
    }
    return { tickets: [...TICKETS], expiresAt: EXPIRES_AT };
  }
  function cancel(ticket) {
    return SEATS.get(ticket)?.phase === "reserved" && SEATS.delete(ticket);
  }
  function activate(key) {
    const CONNECTION = token();
    const RETIRED = SEATS.get(key)?.retiredConnection;
    if (RETIRED !== void 0 && RETIRED === CONNECTION) {
      throw new Error("Connection issuer reused a fenced connection token");
    }
    SEATS.set(key, { phase: "active", expiresAt: Infinity, connection: CONNECTION });
    return CONNECTION;
  }
  function tryResume(ticket) {
    sweep(now());
    const SEAT = SEATS.get(ticket);
    if (SEAT?.phase === "active") {
      return { status: "already-connected" };
    }
    if (SEAT?.phase !== "held") {
      return { status: "invalid-session" };
    }
    return { status: "resumed", connection: activate(ticket) };
  }
  return {
    /** Capture only a certified cutoff; contains bearer tickets and must stay in trusted RAM. */
    captureRecovery({ roomId, epoch }) {
      const CUTOFF_AT = now();
      assertSeatBoundary(roomId, epoch, CUTOFF_AT);
      sweep(CUTOFF_AT);
      return JSON.stringify({
        schema: 1,
        roomId,
        epoch,
        cutoffAt: CUTOFF_AT,
        capacity,
        reservationMs,
        reconnectMs,
        entries: [...SEATS].map(([ticket, seat]) => [
          ticket,
          seat.phase,
          seat.phase === "active" ? null : seat.expiresAt,
          seat.phase === "active" ? seat.connection : seat.retiredConnection ?? null
        ])
      });
    },
    get size() {
      sweep(now());
      return SEATS.size;
    },
    reserve() {
      const AT = now();
      sweep(AT);
      if (SEATS.size >= capacity) {
        return null;
      }
      const TICKET = token();
      const EXPIRES_AT = AT + reservationMs;
      SEATS.set(TICKET, { phase: "reserved", expiresAt: EXPIRES_AT });
      return { ticket: TICKET, expiresAt: EXPIRES_AT };
    },
    reserveParty,
    cancelParty(tickets) {
      if (!Array.isArray(tickets)) {
        throw new TypeError("Expected a list of party tickets");
      }
      sweep(now());
      let count = 0;
      for (const TICKET of tickets) {
        if (cancel(TICKET)) {
          count++;
        }
      }
      return count;
    },
    claim(ticket) {
      sweep(now());
      return SEATS.get(ticket)?.phase === "reserved" ? { connection: activate(ticket) } : null;
    },
    tryResume,
    resume(ticket) {
      const RESULT = tryResume(ticket);
      return RESULT.status === "resumed" ? { connection: RESULT.connection } : null;
    },
    disconnect(ticket, connection, { hold = true } = {}) {
      const SEAT = SEATS.get(ticket);
      if (SEAT?.phase !== "active" || SEAT.connection !== connection) {
        return false;
      }
      if (!hold || !reconnectMs) {
        SEATS.delete(ticket);
      } else {
        SEATS.set(ticket, { phase: "held", expiresAt: now() + reconnectMs });
      }
      return true;
    },
    cancel
  };
}
function validSeatToken(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 512;
}
function assertSeatBoundary(roomId, epoch, cutoffAt) {
  if (!validSeatToken(roomId) || !Number.isSafeInteger(epoch) || epoch < 0 || !Number.isFinite(cutoffAt)) {
    throw new RangeError("Invalid seat recovery boundary");
  }
}
function recoverSeatEntries(entries, capacity, cutoffAt, reconnectMs, reservationMs, restoredAt) {
  if (!Array.isArray(entries) || entries.length > capacity) {
    throw new RangeError("Invalid seat recovery occupancy");
  }
  const SEATS = /* @__PURE__ */ new Map();
  for (const ROW of entries) {
    if (!Array.isArray(ROW) || ROW.length !== 4) {
      throw new RangeError("Invalid seat recovery record");
    }
    const [TICKET, PHASE, EXPIRY, CONNECTION] = ROW;
    if (!validSeatToken(TICKET) || SEATS.has(TICKET)) {
      throw new RangeError("Invalid seat recovery ticket");
    }
    if (PHASE === "active") {
      if (EXPIRY !== null || !validSeatToken(CONNECTION)) {
        throw new RangeError("Invalid seat recovery connection");
      }
      const HELD_UNTIL = cutoffAt + reconnectMs;
      SEATS.set(
        TICKET,
        HELD_UNTIL > restoredAt ? { phase: "held", expiresAt: HELD_UNTIL, retiredConnection: CONNECTION } : null
      );
    } else if (PHASE === "held" || PHASE === "reserved") {
      if (!Number.isFinite(EXPIRY) || EXPIRY <= cutoffAt || EXPIRY > cutoffAt + (PHASE === "held" ? reconnectMs : reservationMs) || CONNECTION !== null && (PHASE !== "held" || !validSeatToken(CONNECTION))) {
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
async function restoreChannelSeats(raw, { roomId, epoch, nextEpoch, cutoffAt, sha256, options }) {
  assertSeatBoundary(roomId, epoch, cutoffAt);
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
    recoverSeatEntries(SNAPSHOT.entries, CAPACITY, cutoffAt, RECONNECT_MS, RESERVATION_MS, AT)
  );
}
function createChannelDirectory({
  instances,
  maxChannels,
  mode = "auto",
  nextChannelId = () => crypto.randomUUID(),
  placements = [],
  selectInstance = (candidates) => candidates[0]?.id
}) {
  if (!Array.isArray(instances) || !Number.isSafeInteger(maxChannels) || maxChannels < 1 || !["single", "auto"].includes(mode)) {
    throw new TypeError("Invalid channel directory options");
  }
  const HOSTS = /* @__PURE__ */ new Map();
  const CHANNELS = /* @__PURE__ */ new Map();
  const LIMIT = mode === "single" ? 1 : maxChannels;
  function register(port) {
    if (typeof port.id !== "string" || !port.id || HOSTS.has(port.id) || !Number.isSafeInteger(port.maxChannels) || port.maxChannels < 1 || ["open", "reserve", "retire"].some((name) => typeof port[name] !== "function") || port.reserveParty !== void 0 && typeof port.reserveParty !== "function" || port.reserveIfReset !== void 0 && typeof port.reserveIfReset !== "function") {
      throw new TypeError("Invalid channel instance");
    }
    HOSTS.set(port.id, { port, count: 0, accepting: true });
  }
  for (const PORT of instances) {
    register(PORT);
  }
  let pending = Promise.resolve();
  function serialized(run) {
    const OPERATION = pending.then(run);
    pending = OPERATION.catch(() => {
    });
    return OPERATION;
  }
  const OPENING = /* @__PURE__ */ new Map();
  async function open(id, host) {
    if (!id || CHANNELS.has(id)) {
      throw new Error("Duplicate or missing channel ID");
    }
    if (!OPENING.has(id)) {
      OPENING.set(id, host);
      host.count++;
    } else if (OPENING.get(id) !== host) {
      throw new Error("Channel already allocated");
    }
    await host.port.open(id);
    OPENING.delete(id);
    const ROUTE = Object.freeze({ channelId: id, instanceId: host.port.id });
    CHANNELS.set(id, ROUTE);
    return ROUTE;
  }
  const READY = serialized(async () => {
    if (placements.length > LIMIT) {
      throw new RangeError("Too many channel placements");
    }
    for (const { channelId: CHANNEL_ID, instanceId: INSTANCE_ID } of placements) {
      const HOST = HOSTS.get(INSTANCE_ID);
      if (!HOST || HOST.count >= HOST.port.maxChannels) {
        throw new RangeError("Instance placement is unavailable");
      }
      await open(CHANNEL_ID, HOST);
    }
  });
  return {
    ready: READY,
    registerInstance(port) {
      return serialized(async () => {
        await READY;
        register(port);
      });
    },
    setAccepting(instanceId, accepting) {
      return serialized(async () => {
        await READY;
        const HOST = HOSTS.get(instanceId);
        if (!HOST) {
          return false;
        }
        HOST.accepting = Boolean(accepting);
        return true;
      });
    },
    assign({ previousChannelId, partySize } = {}) {
      return serialized(async () => {
        await READY;
        const PARTY = partySize !== void 0;
        if (PARTY) {
          assertPartySize(partySize);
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
          if (!Array.isArray(TICKETS) || TICKETS.length !== partySize || new Set(TICKETS).size !== partySize || !TICKETS.every(validSeatToken) || !Number.isFinite(LEASE.expiresAt)) {
            throw new Error("Invalid party lease");
          }
          return { tickets: TICKETS, expiresAt: LEASE.expiresAt };
        }
        const PREVIOUS_ROUTE = CHANNELS.get(previousChannelId);
        let unavailable = false;
        for (const ROUTE of CHANNELS.values()) {
          if (ROUTE === PREVIOUS_ROUTE || !HOSTS.get(ROUTE.instanceId).accepting) {
            continue;
          }
          try {
            const LEASE = await reserve(HOSTS.get(ROUTE.instanceId).port, ROUTE.channelId);
            if (LEASE) {
              return { status: "assigned", route: ROUTE, ...LEASE };
            }
          } catch {
            unavailable = true;
          }
        }
        for (const [CHANNEL_ID, HOST2] of OPENING) {
          if (CHANNEL_ID === previousChannelId || !HOST2.accepting) {
            continue;
          }
          try {
            const ROUTE = await open(CHANNEL_ID, HOST2);
            const LEASE = await reserve(HOST2.port, CHANNEL_ID);
            if (LEASE) {
              return { status: "assigned", route: ROUTE, ...LEASE };
            }
          } catch {
            unavailable = true;
          }
        }
        const PREVIOUS_HOST = PREVIOUS_ROUTE ? HOSTS.get(PREVIOUS_ROUTE.instanceId) : OPENING.get(previousChannelId);
        if (!PARTY && PREVIOUS_HOST?.accepting && PREVIOUS_HOST.port.reserveIfReset) {
          try {
            const ROUTE = PREVIOUS_ROUTE ?? await open(previousChannelId, PREVIOUS_HOST);
            const LEASE = await PREVIOUS_HOST.port.reserveIfReset(ROUTE.channelId);
            if (LEASE) {
              return { status: "assigned", route: ROUTE, ...LEASE };
            }
          } catch {
            unavailable = true;
          }
        }
        const CANDIDATES = [...HOSTS.values()].filter(
          ({ port, count, accepting }) => accepting && count < port.maxChannels && (!PARTY || port.reserveParty)
        ).map(({ port, count }) => ({
          id: port.id,
          channels: count,
          maxChannels: port.maxChannels
        }));
        if (PARTY && !CANDIDATES.length && ![...HOSTS.values()].some(({ port }) => port.reserveParty)) {
          return { status: "unavailable" };
        }
        if (CHANNELS.size + OPENING.size >= LIMIT || !CANDIDATES.length) {
          return { status: unavailable ? "unavailable" : "full" };
        }
        const ID = selectInstance(CANDIDATES);
        const HOST = CANDIDATES.some((candidate) => candidate.id === ID) && HOSTS.get(ID);
        if (!HOST) {
          return { status: "unavailable" };
        }
        try {
          const ROUTE = await open(nextChannelId(), HOST);
          const LEASE = await reserve(HOST.port, ROUTE.channelId);
          return LEASE ? { status: "assigned", route: ROUTE, ...LEASE } : { status: "full" };
        } catch {
          return { status: "unavailable" };
        }
      });
    },
    // Reconnect uses the original route, never ordinary assignment.
    route(channelId) {
      return CHANNELS.get(channelId) ?? null;
    },
    list() {
      return [...CHANNELS.values()];
    },
    retire(channelId) {
      return serialized(async () => {
        await READY;
        const ROUTE = CHANNELS.get(channelId);
        if (!ROUTE) {
          return false;
        }
        const HOST = HOSTS.get(ROUTE.instanceId);
        if (!await HOST.port.retire(channelId)) {
          return false;
        }
        CHANNELS.delete(channelId);
        HOST.count--;
        return true;
      });
    }
  };
}
function createMemoryChannelInstance({ id, maxChannels, createChannel, seatOptions }) {
  if (!Number.isSafeInteger(maxChannels) || maxChannels < 1) {
    throw new RangeError("Invalid instance capacity");
  }
  const CHANNELS = /* @__PURE__ */ new Map();
  function seatsOf(channelId) {
    const CHANNEL = CHANNELS.get(channelId);
    if (!CHANNEL) {
      throw new Error("Channel unavailable");
    }
    return CHANNEL.seats;
  }
  return {
    id,
    maxChannels,
    open(channelId) {
      if (CHANNELS.has(channelId)) {
        return;
      }
      if (CHANNELS.size >= maxChannels) {
        throw new Error("Instance full");
      }
      const SEATS = createChannelSeats(seatOptions);
      CHANNELS.set(channelId, { seats: SEATS, runtime: createChannel(channelId) });
    },
    get(channelId) {
      return CHANNELS.get(channelId) ?? null;
    },
    reserve(channelId) {
      return seatsOf(channelId).reserve();
    },
    reserveParty(channelId, size) {
      return seatsOf(channelId).reserveParty(size);
    },
    retire(channelId) {
      const CHANNEL = CHANNELS.get(channelId);
      if (!CHANNEL) {
        return true;
      }
      if (CHANNEL.seats.size) {
        return false;
      }
      CHANNEL.runtime.close();
      CHANNELS.delete(channelId);
      return true;
    }
  };
}

// modules/game-server/matchmaker.js
var KEY_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,47}$/;
var FRAME_LIMIT = 2048;
var BACKLOG_LIMIT = 256 * 1024;
var PACKET_LIMIT = 8;
function createOneToOneMatchmaker({
  games,
  maxConnections = 256,
  joinMs = 5e3,
  waitMs = 9e4,
  acceptMs = 5e3
} = {}) {
  if (!Array.isArray(games) || games.length === 0 || games.some((code) => typeof code !== "string" || !KEY_PATTERN.test(code)) || ![maxConnections, joinMs, waitMs, acceptMs].every(
    (value) => Number.isSafeInteger(value) && value > 0 && value <= 2147483647
  )) {
    throw new TypeError("Invalid 1:1 matchmaking options");
  }
  const ALLOWED = new Set(games);
  const CLIENTS = /* @__PURE__ */ new Set();
  const QUEUES = /* @__PURE__ */ new Map();
  let closed = false;
  function send(client, frame) {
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
  function remove(client) {
    CLIENTS.delete(client);
    clearTimeout(client.timer);
    const QUEUE = QUEUES.get(client.key);
    QUEUE?.delete(client);
    if (QUEUE?.size === 0) {
      QUEUES.delete(client.key);
    }
    client.socket.removeEventListener("message", client.onMessage);
    client.socket.removeEventListener("close", client.onClose);
    client.socket.removeEventListener("error", client.onClose);
  }
  function end(client, result) {
    if (!CLIENTS.has(client)) {
      return;
    }
    const OTHER = client.peer?.other;
    remove(client);
    if (result !== "complete") {
      send(client, { type: "ended", reason: result });
    }
    try {
      client.socket.close(1e3, result);
    } catch {
    }
    if (OTHER && CLIENTS.has(OTHER)) {
      end(OTHER, result === "complete" ? "complete" : "peer-left");
    }
  }
  function deadline(client, ms, reason) {
    clearTimeout(client.timer);
    client.timer = setTimeout(() => end(client, reason), ms);
  }
  function queueKey({ gameCode, version, mode = "default" }) {
    if (!ALLOWED.has(gameCode) || typeof version !== "string" || !version.trim() || version.length > 64 || typeof mode !== "string" || !KEY_PATTERN.test(mode)) {
      return null;
    }
    return JSON.stringify([gameCode, version, mode]);
  }
  function queue(client, frame) {
    const KEY = queueKey(frame);
    if (!KEY) {
      end(client, "invalid-queue");
      return;
    }
    client.key = KEY;
    let waiting = QUEUES.get(KEY);
    if (!waiting) {
      waiting = /* @__PURE__ */ new Set();
      QUEUES.set(KEY, waiting);
    }
    for (const CANDIDATE of waiting) {
      if (CANDIDATE.socket.readyState !== 1) {
        remove(CANDIDATE);
        continue;
      }
      if (CANDIDATE.playerId != null && CANDIDATE.playerId === client.playerId) {
        end(client, "duplicate-player");
        return;
      }
      waiting.delete(CANDIDATE);
      if (waiting.size === 0) {
        QUEUES.delete(KEY);
      }
      const MATCH_ID = crypto.randomUUID();
      const ROOM_CODE = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1e4).padStart(4, "0");
      const INVITE = { matchId: MATCH_ID, roomCode: ROOM_CODE, namespace: `${frame.gameCode}:match:${MATCH_ID}` };
      CANDIDATE.peer = { other: client, role: "host", invite: INVITE };
      client.peer = { other: CANDIDATE, role: "join", invite: INVITE };
      for (const MEMBER of [CANDIDATE, client]) {
        deadline(MEMBER, acceptMs, "accept-timeout");
        if (!send(MEMBER, {
          type: "matched",
          ...INVITE,
          role: MEMBER.peer.role
        })) {
          end(MEMBER, "peer-left");
          return;
        }
      }
      return;
    }
    QUEUES.set(KEY, waiting);
    waiting.add(client);
    deadline(client, waitMs, "queue-timeout");
    if (!send(client, { type: "queued" })) {
      end(client, "queue-closed");
    }
  }
  function receive(client, data) {
    if (!CLIENTS.has(client)) {
      return;
    }
    if (typeof data !== "string" || data.length > FRAME_LIMIT || ++client.packets > PACKET_LIMIT) {
      end(client, "invalid-frame");
      return;
    }
    let frame;
    try {
      frame = JSON.parse(data);
    } catch {
      end(client, "invalid-frame");
      return;
    }
    if (frame?.type === "cancel") {
      end(client, "cancelled");
    } else if (!client.key && frame?.type === "join") {
      queue(client, frame);
    } else if (client.peer && frame?.type === "accept" && frame.matchId === client.peer.invite.matchId) {
      client.ready = true;
      if (client.peer.other.ready) {
        const OTHER = client.peer.other;
        if (client.socket.readyState !== 1 || OTHER.socket.readyState !== 1) {
          end(client, "peer-left");
          return;
        }
        for (const MEMBER of [OTHER, client]) {
          if (!send(MEMBER, { type: "start", matchId: MEMBER.peer.invite.matchId })) {
            end(MEMBER, "peer-left");
            return;
          }
        }
        end(client, "complete");
      }
    } else {
      end(client, "invalid-frame");
    }
  }
  return {
    get size() {
      return CLIENTS.size;
    },
    hasWaiting(queue2) {
      const KEY = queueKey(queue2);
      if (!KEY) {
        return null;
      }
      for (const CLIENT of QUEUES.get(KEY) ?? []) {
        if (CLIENT.socket.readyState === 1) {
          return true;
        }
      }
      return false;
    },
    connect(socket, { playerId } = {}) {
      if (closed || CLIENTS.size >= maxConnections) {
        send({ socket }, { type: "ended", reason: "busy" });
        socket.close(1e3, "busy");
        return false;
      }
      const CLIENT = { socket, playerId, packets: 0 };
      CLIENT.onMessage = (event) => receive(CLIENT, event.data);
      CLIENT.onClose = () => end(CLIENT, "queue-closed");
      CLIENTS.add(CLIENT);
      socket.addEventListener("message", CLIENT.onMessage);
      socket.addEventListener("close", CLIENT.onClose);
      socket.addEventListener("error", CLIENT.onClose);
      deadline(CLIENT, joinMs, "join-timeout");
      return true;
    },
    close() {
      closed = true;
      for (const CLIENT of CLIENTS) {
        end(CLIENT, "server-closed");
      }
    }
  };
}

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
var SIGNAL_MAX = 65536;
var SIGNALS = /* @__PURE__ */ new Set(["offer", "answer", "ice", "bye"]);
function identifier(value) {
  return typeof value === "string" && value.length > 0 && value.length <= 128;
}
function validBinding(data) {
  return identifier(data?.controlSeat) && identifier(data?.playerId) && Number.isSafeInteger(data?.index) && data.index >= 0 && data.index < 256 && Number.isSafeInteger(data?.connection) && data.connection > 0 && Number.isSafeInteger(data.activeAt) && data.activeAt >= 0;
}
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
    if (!ACTIVE || ACTIVE.socket !== ownerSocket || packet?.roomId !== this.#roomId || packet.epoch !== this.#epoch || !validBinding(packet.binding)) {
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
    if (!this.#current() || packet?.roomId !== this.#roomId || packet.epoch !== this.#epoch || !SIGNALS.has(packet.message?.type) || !identifier(packet.to)) {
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
function createMeshIdentity(options) {
  return new MeshIdentity(options);
}

// modules/game-server/party-chain.js
function createPartyChains({ capacity }) {
  if (!Number.isSafeInteger(capacity) || capacity < 2) {
    throw new RangeError("Party capacity must be at least two");
  }
  const CHAINS = /* @__PURE__ */ new Map();
  function valid(id) {
    return typeof id === "string" && id.length > 0;
  }
  function members(id) {
    if (!valid(id)) {
      throw new TypeError("Expected a nonempty player ID");
    }
    return CHAINS.get(id) ?? Object.freeze([id]);
  }
  function bind(ids) {
    Object.freeze(ids);
    for (const ID of ids) {
      CHAINS.set(ID, ids);
    }
  }
  function endpoint(ids, id) {
    return ids[0] === id || ids.at(-1) === id;
  }
  function canConnect(a, b) {
    if (!valid(a) || !valid(b) || a === b) {
      return false;
    }
    const LEFT = members(a);
    const RIGHT = members(b);
    return LEFT !== RIGHT && LEFT.length + RIGHT.length <= capacity && endpoint(LEFT, a) && endpoint(RIGHT, b);
  }
  function dissolve(id) {
    const PARTY = CHAINS.get(id);
    if (!PARTY) {
      return false;
    }
    for (const MEMBER of PARTY) {
      CHAINS.delete(MEMBER);
    }
    return true;
  }
  return {
    members,
    canConnect,
    connect(a, b) {
      if (!canConnect(a, b)) {
        return false;
      }
      const LEFT = members(a);
      const RIGHT = members(b);
      bind([...LEFT.at(-1) === a ? LEFT : LEFT.toReversed(), ...RIGHT[0] === b ? RIGHT : RIGHT.toReversed()]);
      return true;
    },
    leave(id) {
      const PARTY = CHAINS.get(id);
      if (!PARTY) {
        return false;
      }
      if (PARTY.length === 2) {
        return dissolve(id);
      }
      CHAINS.delete(id);
      bind(PARTY.filter((member) => member !== id));
      return true;
    },
    dissolve
  };
}

// modules/game-server/ready-room.js
function createReadyRoom({ members, countdownMs = 3e3, now = Date.now }) {
  if (!Array.isArray(members) || !members.length || members.some((id) => typeof id !== "string" || !id.trim())) {
    throw new TypeError("Expected non-empty member IDs");
  }
  const MEMBERS = new Set(members);
  if (MEMBERS.size !== members.length || MEMBERS.has(void 0)) {
    throw new TypeError("Expected unique member IDs");
  }
  if (!Number.isFinite(countdownMs) || countdownMs < 0 || typeof now !== "function") {
    throw new TypeError("Invalid readiness clock");
  }
  const READY = /* @__PURE__ */ new Set();
  let deadlineMs = null;
  let started = false;
  function refresh() {
    deadlineMs = !started && MEMBERS.size >= 2 && READY.size === MEMBERS.size ? now() + countdownMs : null;
  }
  function unready(id) {
    if (started || !READY.delete(id)) {
      return false;
    }
    deadlineMs = null;
    return true;
  }
  return {
    toggle(id) {
      if (started || !MEMBERS.has(id)) {
        return false;
      }
      if (READY.has(id)) {
        return unready(id);
      }
      READY.add(id);
      refresh();
      return true;
    },
    unready,
    leave(id) {
      if (!MEMBERS.delete(id)) {
        return false;
      }
      READY.delete(id);
      refresh();
      return true;
    },
    reset() {
      READY.clear();
      started = false;
      deadlineMs = null;
    },
    snapshot() {
      return {
        members: [...MEMBERS],
        ready: [...READY],
        remainingMs: deadlineMs === null ? null : Math.max(0, deadlineMs - now())
      };
    },
    start() {
      if (deadlineMs === null || !(now() >= deadlineMs)) {
        return false;
      }
      started = true;
      deadlineMs = null;
      return true;
    }
  };
}

// modules/game-server/room-profile.js
var IDENTIFIER = /^[a-z][a-z0-9-]{0,47}$/u;
function selectRoomProfile(rooms, count) {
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

// modules/game-server/index.js
function createAuthoritativeSession({
  world,
  createInput,
  mergeInput,
  resetInput,
  consumeInput,
  inputTimeoutMs = 500
}) {
  if (!Number.isFinite(inputTimeoutMs) || inputTimeoutMs < 0) {
    throw new RangeError("inputTimeoutMs must be a non-negative finite number");
  }
  const PARTICIPANTS = /* @__PURE__ */ new Map();
  const INPUTS = /* @__PURE__ */ new Map();
  let disposed = false;
  return {
    get size() {
      return PARTICIPANTS.size;
    },
    join(id, nowMs) {
      if (disposed || PARTICIPANTS.has(id)) {
        return false;
      }
      const INPUT = createInput();
      world.join(id);
      PARTICIPANTS.set(id, { receivedSeq: -1, ackSeq: -1, receivedAt: nowMs });
      INPUTS.set(id, INPUT);
      return true;
    },
    leave(id) {
      if (!PARTICIPANTS.has(id)) {
        return false;
      }
      world.leave(id);
      PARTICIPANTS.delete(id);
      INPUTS.delete(id);
      return true;
    },
    receive(id, seq, packet, nowMs) {
      const PARTICIPANT = PARTICIPANTS.get(id);
      if (!PARTICIPANT || !Number.isSafeInteger(seq) || seq <= PARTICIPANT.receivedSeq) {
        return false;
      }
      mergeInput(INPUTS.get(id), packet);
      PARTICIPANT.receivedSeq = seq;
      PARTICIPANT.receivedAt = nowMs;
      return true;
    },
    lastReceivedAt(id) {
      return PARTICIPANTS.get(id)?.receivedAt;
    },
    step(nowMs) {
      if (PARTICIPANTS.size === 0) {
        return;
      }
      for (const [ID, PARTICIPANT] of PARTICIPANTS) {
        if (nowMs - PARTICIPANT.receivedAt > inputTimeoutMs) {
          resetInput(INPUTS.get(ID));
        }
      }
      world.tick(INPUTS);
      for (const [ID, PARTICIPANT] of PARTICIPANTS) {
        PARTICIPANT.ackSeq = PARTICIPANT.receivedSeq;
        consumeInput(INPUTS.get(ID));
      }
    },
    snapshot(id) {
      const PARTICIPANT = PARTICIPANTS.get(id);
      if (!PARTICIPANT) {
        return null;
      }
      const SNAPSHOT = world.snapshot(id);
      return SNAPSHOT == null ? null : { snapshot: SNAPSHOT, ackSeq: PARTICIPANT.ackSeq };
    },
    dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      PARTICIPANTS.clear();
      INPUTS.clear();
      world.dispose();
    }
  };
}
export {
  ExactRoomCutover,
  createAuthoritativeSession,
  createChannelDirectory,
  createChannelSeats,
  createMemoryChannelInstance,
  createMeshIdentity,
  createOneToOneMatchmaker,
  createPartyChains,
  createReadyRoom,
  createRelayRuntime,
  createStarRelayClock,
  restoreChannelSeats,
  selectRoomProfile
};
