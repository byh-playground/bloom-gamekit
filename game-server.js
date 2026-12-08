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
  createRelayRuntime
};
