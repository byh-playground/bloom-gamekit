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
  function pulse() {
    try {
      core.pulse();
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
function createChannelSeats({
  capacity,
  reservationMs = 12e3,
  reconnectMs = 3e4,
  now = Date.now,
  token = () => crypto.randomUUID()
}) {
  if (!Number.isSafeInteger(capacity) || capacity < 1 || !Number.isFinite(reservationMs) || reservationMs <= 0 || !Number.isFinite(reconnectMs) || reconnectMs < 0) {
    throw new RangeError("Invalid channel seat options");
  }
  const SEATS = /* @__PURE__ */ new Map();
  function sweep(at) {
    for (const [KEY, SEAT] of SEATS) {
      if (SEAT.expiresAt <= at) {
        SEATS.delete(KEY);
      }
    }
  }
  function activate(key, phase) {
    sweep(now());
    const SEAT = SEATS.get(key);
    if (SEAT?.phase !== phase) {
      return null;
    }
    const CONNECTION = token();
    SEATS.set(key, { phase: "active", expiresAt: Infinity, connection: CONNECTION });
    return { connection: CONNECTION };
  }
  return {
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
    claim(ticket) {
      return activate(ticket, "reserved");
    },
    resume(ticket) {
      return activate(ticket, "held");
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
    cancel(ticket) {
      return SEATS.get(ticket)?.phase === "reserved" && SEATS.delete(ticket);
    }
  };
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
    if (typeof port.id !== "string" || !port.id || HOSTS.has(port.id) || !Number.isSafeInteger(port.maxChannels) || port.maxChannels < 1 || ["open", "reserve", "retire"].some((name) => typeof port[name] !== "function")) {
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
    assign() {
      return serialized(async () => {
        await READY;
        let unavailable = false;
        for (const ROUTE of CHANNELS.values()) {
          if (!HOSTS.get(ROUTE.instanceId).accepting) {
            continue;
          }
          try {
            const LEASE = await HOSTS.get(ROUTE.instanceId).port.reserve(ROUTE.channelId);
            if (LEASE) {
              return { status: "assigned", route: ROUTE, ...LEASE };
            }
          } catch {
            unavailable = true;
          }
        }
        for (const [CHANNEL_ID, HOST2] of OPENING) {
          if (!HOST2.accepting) {
            continue;
          }
          try {
            const ROUTE = await open(CHANNEL_ID, HOST2);
            const LEASE = await HOST2.port.reserve(CHANNEL_ID);
            if (LEASE) {
              return { status: "assigned", route: ROUTE, ...LEASE };
            }
          } catch {
            unavailable = true;
          }
        }
        const CANDIDATES = [...HOSTS.values()].filter(({ port, count, accepting }) => accepting && count < port.maxChannels).map(({ port, count }) => ({
          id: port.id,
          channels: count,
          maxChannels: port.maxChannels
        }));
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
          const LEASE = await HOST.port.reserve(ROUTE.channelId);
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
      const CHANNEL = CHANNELS.get(channelId);
      if (!CHANNEL) {
        throw new Error("Channel unavailable");
      }
      return CHANNEL.seats.reserve();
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
  createAuthoritativeSession,
  createChannelDirectory,
  createChannelSeats,
  createMemoryChannelInstance,
  createRelayRuntime
};
