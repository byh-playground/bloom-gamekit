// modules/community/party.js
var FRAME_LIMIT = 4096;
var HELLO_TIMEOUT_MS = 5e3;
var TRIP_TIMEOUT_MS = 4e4;
var MAX_MEMBERS = 20;
var PARTY_KEY = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu;
function validParty(value, limit) {
  return typeof value?.key === "string" && PARTY_KEY.test(value.key) && Number.isInteger(value.size) && value.size >= 2 && value.size <= limit && Number.isInteger(value.slot) && value.slot >= 0 && value.slot < value.size;
}
function identifier(value) {
  return typeof value === "string" && value.length <= 512 && !!value.trim();
}
function read(data) {
  if (typeof data !== "string" || data.length > FRAME_LIMIT) {
    throw new Error("Invalid party frame");
  }
  return JSON.parse(data);
}
function checkOptions(protocol, version, timeoutMs) {
  if (!identifier(protocol) || version !== void 0 && !identifier(version) || !Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    throw new TypeError("Invalid party protocol or timeout");
  }
}
function failure() {
  return new Error("Party admission cancelled");
}
async function openParty({
  healthUrl,
  party,
  protocol,
  version,
  meta = null,
  signal,
  onAbort = () => {
  },
  timeoutMs = TRIP_TIMEOUT_MS + 2e3,
  WebSocketClass: socketClass = globalThis.WebSocket
}) {
  checkOptions(protocol, version, timeoutMs);
  if (!validParty(party, MAX_MEMBERS) || typeof onAbort !== "function") {
    throw new TypeError("Invalid party client");
  }
  signal.throwIfAborted();
  const URL = new globalThis.URL("/party", healthUrl);
  if (!["http:", "https:", "ws:", "wss:"].includes(URL.protocol)) {
    throw new TypeError("Invalid party endpoint");
  }
  URL.protocol = URL.protocol === "https:" || URL.protocol === "wss:" ? "wss:" : "ws:";
  const HELLO = JSON.stringify({
    type: "join",
    protocol,
    version,
    key: party.key,
    slot: party.slot,
    size: party.size,
    meta
  });
  if (HELLO.length > FRAME_LIMIT) {
    throw new RangeError("Party metadata too large");
  }
  const SOCKET = new socketClass(URL.href);
  let pending, phase = "joining";
  const TIMER = setTimeout(() => stop(failure()), timeoutMs);
  function abort() {
    stop(signal.reason);
  }
  function stop(error) {
    if (phase === "closed") {
      return;
    }
    phase = "closed";
    clearTimeout(TIMER);
    signal.removeEventListener("abort", abort);
    SOCKET.onopen = SOCKET.onmessage = SOCKET.onerror = SOCKET.onclose = null;
    SOCKET.close();
    pending?.reject(error ?? failure());
    pending = null;
    if (error && !signal.aborted) {
      onAbort(error);
    }
  }
  function request(body, expected, next) {
    const REPLY = Promise.withResolvers();
    pending = { ...REPLY, expected, next };
    function send() {
      if (phase === "closed") {
        return;
      }
      try {
        SOCKET.send(body);
      } catch (error) {
        stop(error);
      }
    }
    if (SOCKET.readyState === 0) {
      SOCKET.onopen = send;
    } else if (SOCKET.readyState === 1) {
      send();
    } else {
      stop(failure());
    }
    return REPLY.promise;
  }
  signal.addEventListener("abort", abort, { once: true });
  SOCKET.onerror = SOCKET.onclose = () => stop(failure());
  SOCKET.onmessage = ({ data }) => {
    let packet;
    try {
      packet = read(data);
    } catch (error) {
      stop(error);
      return;
    }
    if (!pending || packet?.type !== pending.expected) {
      stop(failure());
      return;
    }
    const REPLY = pending;
    pending = null;
    phase = REPLY.next;
    if (phase === "committed") {
      stop();
    }
    REPLY.resolve(packet);
  };
  const RESULT = await request(HELLO, "negotiated", "warming");
  return {
    negotiated: RESULT.value,
    async reserve() {
      if (phase !== "warming") {
        throw failure();
      }
      phase = "reserving";
      const SEAT = await request('{"type":"ready"}', "reserved", "admitting");
      if (!identifier(SEAT.channel) || !identifier(SEAT.ticket)) {
        stop(failure());
        throw failure();
      }
      return { channel: SEAT.channel, ticket: SEAT.ticket };
    },
    async admitted() {
      if (phase !== "admitting") {
        throw failure();
      }
      phase = "committing";
      await request('{"type":"admitted"}', "committed", "committed");
    },
    close: () => stop()
  };
}
function createPartyLobby({
  protocol,
  version,
  maxPartySize,
  validateMeta = (meta) => meta === null,
  negotiate = () => null,
  assign,
  cancel,
  onError = (error) => console.error(error),
  timeoutMs = TRIP_TIMEOUT_MS
}) {
  checkOptions(protocol, version, timeoutMs);
  if (!Number.isInteger(maxPartySize) || maxPartySize < 2 || maxPartySize > MAX_MEMBERS || ![validateMeta, negotiate, assign, cancel, onError].every((fn) => typeof fn === "function")) {
    throw new TypeError("Invalid party lobby");
  }
  const TRIPS = /* @__PURE__ */ new Map();
  return (socket) => {
    let participant, closed = false;
    const TIMER = setTimeout(() => reject("Missing party hello"), HELLO_TIMEOUT_MS);
    function drop() {
      if (closed) {
        return;
      }
      closed = true;
      clearTimeout(TIMER);
      participant?.close();
    }
    function reject(reason) {
      drop();
      if (socket.readyState === 1) {
        socket.close(1008, reason);
      }
    }
    socket.addEventListener("close", drop);
    socket.addEventListener("error", drop);
    socket.addEventListener("message", ({ data }) => {
      if (closed) {
        return;
      }
      let packet;
      try {
        packet = read(data);
      } catch {
        reject("Invalid party frame");
        return;
      }
      if (participant) {
        participant.receive(packet);
        return;
      }
      if (packet?.type !== "join" || packet.protocol !== protocol || packet.version !== version || !validParty(packet, maxPartySize)) {
        reject("Invalid party hello");
        return;
      }
      try {
        if (validateMeta(packet.meta, packet.slot) !== true) {
          reject("Invalid party metadata");
          return;
        }
        if (!TRIPS.has(packet.key)) {
          TRIPS.set(
            packet.key,
            createTrip(packet.size, {
              negotiate,
              assign,
              cancel,
              onError,
              timeoutMs,
              release: () => TRIPS.delete(packet.key)
            })
          );
        }
        clearTimeout(TIMER);
        participant = TRIPS.get(packet.key).add(socket, packet);
        if (!participant) {
          reject("Party slot unavailable");
        }
      } catch (error) {
        reject("Invalid party operation");
        onError(error);
      }
    });
  };
}
function createTrip(size, { negotiate, assign, cancel, onError, timeoutMs, release }) {
  const PLAYERS = /* @__PURE__ */ new Map();
  let phase = "joining", value, lease;
  const TIMER = setTimeout(() => finish(false), timeoutMs);
  function every(check) {
    return PLAYERS.size === size && [...PLAYERS.values()].every(check);
  }
  function finish(success) {
    if (phase === "closed") {
      return;
    }
    phase = "closed";
    clearTimeout(TIMER);
    release();
    if (!success && lease) {
      void Promise.resolve().then(() => cancel(value, lease)).catch(onError);
    }
    for (const { socket: SOCKET } of PLAYERS.values()) {
      if (SOCKET.readyState !== 1) {
        continue;
      }
      try {
        SOCKET.send(JSON.stringify({ type: success ? "committed" : "cancelled" }));
      } catch (error) {
        onError(error);
      }
      SOCKET.close(1e3, "Party rendezvous finished");
    }
  }
  async function reserve() {
    phase = "reserving";
    const RESULT = await assign(value, size);
    if (RESULT?.status !== "assigned") {
      finish(false);
      return;
    }
    if (phase === "closed") {
      await cancel(value, RESULT);
      return;
    }
    lease = RESULT;
    const { channel: CHANNEL, tickets: TICKETS } = RESULT;
    if (!identifier(CHANNEL) || !Array.isArray(TICKETS) || TICKETS.length !== size || new Set(TICKETS).size !== size || !Array.from(TICKETS).every(identifier) || !every((p) => p.socket.readyState === 1)) {
      finish(false);
      return;
    }
    phase = "admitting";
    for (const [SLOT, P] of PLAYERS) {
      P.socket.send(JSON.stringify({ type: "reserved", channel: CHANNEL, ticket: TICKETS[SLOT] }));
    }
  }
  return {
    add(socket, { slot, meta, size: expected }) {
      if (phase !== "joining" || expected !== size || PLAYERS.has(slot)) {
        return null;
      }
      const MEMBER = { socket, meta };
      PLAYERS.set(slot, MEMBER);
      if (PLAYERS.size === size) {
        try {
          value = negotiate(Array.from({ length: size }, (_, i) => PLAYERS.get(i).meta));
          if (value === void 0 || value?.then) {
            throw new TypeError("Expected synchronous party negotiation");
          }
          const FRAME = JSON.stringify({ type: "negotiated", value });
          if (FRAME.length > FRAME_LIMIT) {
            throw new RangeError("Party result too large");
          }
          phase = "warming";
          for (const P of PLAYERS.values()) {
            P.socket.send(FRAME);
          }
        } catch (error) {
          finish(false);
          onError(error);
          return null;
        }
      }
      return {
        close: () => finish(false),
        receive(packet) {
          if (phase === "closed") {
            return;
          }
          if (phase === "warming" && packet?.type === "ready" && !MEMBER.ready) {
            MEMBER.ready = true;
            if (every((p) => p.ready)) {
              void reserve().catch((error) => {
                finish(false);
                onError(error);
              });
            }
          } else if (phase === "admitting" && packet?.type === "admitted" && !MEMBER.admitted) {
            MEMBER.admitted = true;
            if (every((p) => p.admitted && p.socket.readyState === 1)) {
              finish(true);
            }
          } else {
            finish(false);
          }
        }
      };
    }
  };
}

// modules/community/index.js
function randomPeerId() {
  const BYTES = globalThis.crypto.getRandomValues(new Uint8Array(32));
  return Array.from(BYTES, (byte) => byte.toString(16).padStart(2, "0")).join("");
}
function hallSignaler(connection, { identity, signal }) {
  signal.throwIfAborted();
  connection.signal.throwIfAborted();
  const ID = identity?.id ?? randomPeerId();
  const LISTENERS = /* @__PURE__ */ new Set();
  let closed = false;
  const UNSUBSCRIBE = connection.onSignal((packet) => {
    if (closed || packet.from === ID || packet.to !== "*" && packet.to !== ID) {
      return;
    }
    for (const LISTENER of LISTENERS) {
      LISTENER(packet);
    }
  });
  function close() {
    if (closed) {
      return;
    }
    closed = true;
    UNSUBSCRIBE();
    LISTENERS.clear();
    signal.removeEventListener("abort", close);
    connection.signal.removeEventListener("abort", close);
    identity?.close();
  }
  signal.addEventListener("abort", close, { once: true });
  connection.signal.addEventListener("abort", close, { once: true });
  return {
    id: ID,
    close,
    subscribe(listener) {
      if (closed) {
        throw Error("Community signaling has ended");
      }
      LISTENERS.add(listener);
      return () => LISTENERS.delete(listener);
    },
    async send(to, message) {
      if (closed || await connection.sendSignal({ from: ID, to, message }) === false) {
        throw Error("Community signal unavailable");
      }
    }
  };
}
function createCommunityDuel(connection) {
  const PARTY = connection?.party;
  if (PARTY?.size !== 2 || ![0, 1].includes(PARTY.slot) || typeof PARTY.key !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu.test(PARTY.key) || typeof connection.sendSignal !== "function" || typeof connection.onSignal !== "function") {
    throw new TypeError("Expected a two-seat Community activation");
  }
  connection.signal.throwIfAborted();
  const ROOM = String(parseInt(PARTY.key.slice(0, 8), 16) % 1e4).padStart(4, "0");
  return Object.freeze({
    role: PARTY.slot === 0 ? "host" : "join",
    room: ROOM,
    namespace: "bloom-community",
    collisionCheckMs: 0,
    signalerFactory: (options) => hallSignaler(connection, options)
  });
}
var PEER_ID = /^[0-9a-f]{64}$/u;
var SIGNAL_TYPES = /* @__PURE__ */ new Set(["presence", "discover", "offer", "answer", "ice", "bye"]);
function createDuelRelay(roomId, key, participants, send) {
  if (participants.length !== 2 || participants[0] === participants[1]) {
    throw new TypeError("Expected two distinct seats");
  }
  const SEATS = [...participants];
  const IDS = /* @__PURE__ */ new Map();
  return (member, frame) => {
    if (frame.roomId !== roomId || frame.key !== key || !frame.packet) {
      return;
    }
    const OTHER = SEATS.find((seat) => seat !== member);
    if (!SEATS.includes(member) || OTHER.socket?.readyState !== 1) {
      return;
    }
    const { from: FROM, to: TO, message: MESSAGE } = frame.packet;
    if (typeof FROM !== "string" || !PEER_ID.test(FROM) || typeof TO !== "string" || TO !== "*" && !PEER_ID.test(TO) || !SIGNAL_TYPES.has(MESSAGE?.type) && !(MESSAGE?.type === "group" && MESSAGE.mode === "dynamic" && MESSAGE.version === 1 && typeof MESSAGE.op === "string") || FROM === TO || IDS.has(member) && IDS.get(member) !== FROM || IDS.get(OTHER) === FROM || TO !== "*" && IDS.get(OTHER) !== TO) {
      return;
    }
    IDS.set(member, FROM);
    send(OTHER.socket, { type: "game-signal", roomId, key, packet: { from: FROM, to: TO, message: MESSAGE } });
  };
}
export {
  createCommunityDuel,
  createDuelRelay,
  createPartyLobby,
  openParty
};
