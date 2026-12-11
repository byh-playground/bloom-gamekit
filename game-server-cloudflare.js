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

// modules/game-server/adapters/cloudflare/matchmaking.js
function createCloudflareMatchmakingAdapter({
  durableObjectBase,
  binding,
  origins,
  path = "/matchmaking",
  selectPool = () => "matchmaking-v1",
  ...options
}) {
  if (typeof durableObjectBase !== "function" || !binding || !Array.isArray(origins) || !origins.length) {
    throw new TypeError("Invalid matchmaking adapter options");
  }
  const ALLOWED = new Set(origins);
  const STATUS_PATH = `${path}/status`;
  function rejection(request, pathname) {
    if (pathname !== path && pathname !== STATUS_PATH) {
      return new Response("Not found", { status: 404 });
    }
    if (pathname === STATUS_PATH && request.method !== "GET") {
      return new Response("GET required", { status: 405, headers: { Allow: "GET" } });
    }
    if (pathname === path && (request.method !== "GET" || request.headers.get("upgrade")?.toLowerCase() !== "websocket")) {
      return new Response("WebSocket required", { status: 426 });
    }
    if (!ALLOWED.has(request.headers.get("origin"))) {
      return new Response("Origin not allowed", { status: 403 });
    }
    return null;
  }
  class MatchmakingPool extends durableObjectBase {
    constructor(ctx, env) {
      super(ctx, env);
      this.matchmaker = createOneToOneMatchmaker(options);
    }
    fetch(request) {
      const REQUEST_URL = new URL(request.url);
      const REJECTION = rejection(request, REQUEST_URL.pathname);
      if (REJECTION) {
        return REJECTION;
      }
      if (REQUEST_URL.pathname === STATUS_PATH) {
        const WAITING = this.matchmaker.hasWaiting({
          gameCode: REQUEST_URL.searchParams.get("gameCode"),
          version: REQUEST_URL.searchParams.get("version"),
          mode: REQUEST_URL.searchParams.get("mode") ?? void 0
        });
        const HEADERS = {
          "Access-Control-Allow-Origin": request.headers.get("origin"),
          "Cache-Control": "no-store",
          Vary: "Origin"
        };
        return WAITING === null ? new Response("Invalid queue", { status: 400, headers: HEADERS }) : Response.json({ waiting: WAITING }, { headers: HEADERS });
      }
      const [CLIENT, SERVER] = Object.values(new globalThis.WebSocketPair());
      SERVER.accept();
      this.matchmaker.connect(SERVER);
      return new Response(null, { status: 101, webSocket: CLIENT });
    }
  }
  const WORKER = {
    fetch(request, env) {
      const REJECTION = rejection(request, new URL(request.url).pathname);
      if (REJECTION) {
        return REJECTION;
      }
      const NAMESPACE = env[binding];
      return NAMESPACE.get(NAMESPACE.idFromName(selectPool(request, env))).fetch(request);
    }
  };
  return { worker: WORKER, MatchmakingPool };
}

// modules/game-server/adapters/cloudflare/index.js
function createCloudflareRelayAdapter({
  durableObjectBase,
  binding,
  selectRoom,
  createCore,
  readHealth,
  tickMs,
  healthPath = "/health",
  socketPath = "/multiplayer",
  onError = () => {
  },
  schedule,
  cancel
} = {}) {
  if (typeof durableObjectBase !== "function" || !binding || typeof selectRoom !== "function" || typeof createCore !== "function" || typeof readHealth !== "function") {
    throw new TypeError("Invalid Cloudflare relay adapter options");
  }
  function isRoute(path) {
    return path === healthPath || path === socketPath;
  }
  function healthResponse(body, status) {
    return Response.json(body, {
      status,
      headers: { "access-control-allow-origin": "*", "cache-control": "no-store" }
    });
  }
  class Room extends durableObjectBase {
    constructor(ctx, env) {
      super(ctx, env);
      this.runtime = createRelayRuntime({ createCore: () => createCore(env), tickMs, onError, schedule, cancel });
    }
    fetch(request) {
      const PATH = new URL(request.url).pathname;
      if (!isRoute(PATH)) {
        return new Response("Not found", { status: 404 });
      }
      if (request.method !== "GET") {
        return new Response("GET required", { status: 405 });
      }
      if (PATH === healthPath) {
        try {
          const HEALTH = readHealth(this.runtime.inspect(), this.env);
          return healthResponse(HEALTH, HEALTH.available ? 200 : 503);
        } catch {
          return healthResponse({ available: false }, 503);
        }
      }
      if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
        return new Response("WebSocket required", { status: 426 });
      }
      let server;
      try {
        if (!readHealth(this.runtime.inspect(), this.env).available) {
          return new Response("Relay unavailable", { status: 503 });
        }
        const [CLIENT, SERVER] = Object.values(new globalThis.WebSocketPair());
        server = SERVER;
        server.accept();
        this.runtime.connect(server);
        return new Response(null, { status: 101, webSocket: CLIENT });
      } catch {
        try {
          server?.close(1011, "Relay unavailable");
        } catch {
        }
        return new Response("Relay unavailable", { status: 503 });
      }
    }
  }
  const WORKER = {
    fetch(request, env) {
      if (!isRoute(new URL(request.url).pathname)) {
        return new Response("Not found", { status: 404 });
      }
      const NAMESPACE = env[binding];
      const LOCATION = selectRoom(request, env);
      const ID = NAMESPACE.idFromName(LOCATION.name);
      const STUB = LOCATION.locationHint ? NAMESPACE.get(ID, { locationHint: LOCATION.locationHint }) : NAMESPACE.get(ID);
      return STUB.fetch(request);
    }
  };
  return { Room, worker: WORKER };
}
export {
  createCloudflareMatchmakingAdapter,
  createCloudflareRelayAdapter
};
