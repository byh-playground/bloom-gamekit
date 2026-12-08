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
  }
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
      this.runtime = createRelayRuntime({ createCore: () => createCore(env), tickMs, onError });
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
  createCloudflareRelayAdapter
};
