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

// modules/game-server/adapters/cloudflare/matchmaking.js
function createCloudflareMatchmakingAdapter(options) {
  return new CloudflareMatchmakingAdapter().open(options);
}
function createCloudflareGroupMatchmakingAdapter(options) {
  return new CloudflareMatchmakingAdapter().open(
    {
      path: "/matchmaking/group",
      selectPool: () => "group-matchmaking-v1",
      ...options
    },
    true
  );
}
var CloudflareMatchmakingAdapter = class {
  #path;
  #allowed;
  #statusPath;
  #worker;
  open({ durableObjectBase, binding, origins, path = "/matchmaking", selectPool = () => "matchmaking-v1", ...options }, group = false) {
    const OWNER = this;
    this.#path = path;
    if (typeof durableObjectBase !== "function" || !binding || !Array.isArray(origins) || !origins.length) {
      throw new TypeError("Invalid matchmaking adapter options");
    }
    this.#allowed = new Set(origins);
    this.#statusPath = `${this.#path}/status`;
    class MatchmakingPool extends durableObjectBase {
      constructor(ctx, env) {
        super(ctx, env);
        this.matchmaker = group ? createGroupMatchmaker(options) : createOneToOneMatchmaker(options);
      }
      fetch(request) {
        const REQUEST_URL = new URL(request.url);
        const REJECTION = OWNER.#rejection(request, REQUEST_URL.pathname);
        if (REJECTION) {
          return REJECTION;
        }
        if (REQUEST_URL.pathname === OWNER.#statusPath) {
          const QUEUE = {
            gameCode: REQUEST_URL.searchParams.get("gameCode"),
            version: REQUEST_URL.searchParams.get("version"),
            mode: REQUEST_URL.searchParams.get("mode") ?? void 0
          };
          const WAITING = group ? this.matchmaker.status(QUEUE) : this.matchmaker.hasWaiting(QUEUE);
          const HEADERS = {
            "Access-Control-Allow-Origin": request.headers.get("origin"),
            "Cache-Control": "no-store",
            Vary: "Origin"
          };
          return WAITING === null ? new Response("Invalid queue", { status: 400, headers: HEADERS }) : Response.json(group ? WAITING : { waiting: WAITING }, { headers: HEADERS });
        }
        const [CLIENT, SERVER] = Object.values(new globalThis.WebSocketPair());
        SERVER.accept();
        this.matchmaker.connect(SERVER);
        return new Response(null, { status: 101, webSocket: CLIENT });
      }
    }
    this.#worker = {
      fetch(request, env) {
        const REJECTION = OWNER.#rejection(request, new URL(request.url).pathname);
        if (REJECTION) {
          return REJECTION;
        }
        const NAMESPACE = env[binding];
        return NAMESPACE.get(NAMESPACE.idFromName(selectPool(request, env))).fetch(request);
      }
    };
    return group ? { worker: this.#worker, GroupMatchmakingPool: MatchmakingPool } : { worker: this.#worker, MatchmakingPool };
  }
  #rejection(request, pathname) {
    if (pathname !== this.#path && pathname !== this.#statusPath) {
      return new Response("Not found", { status: 404 });
    }
    if (pathname === this.#statusPath && request.method !== "GET") {
      return new Response("GET required", { status: 405, headers: { Allow: "GET" } });
    }
    if (pathname === this.#path && (request.method !== "GET" || request.headers.get("upgrade")?.toLowerCase() !== "websocket")) {
      return new Response("WebSocket required", { status: 426 });
    }
    if (!this.#allowed.has(request.headers.get("origin"))) {
      return new Response("Origin not allowed", { status: 403 });
    }
    return null;
  }
};

// modules/game-server/adapters/cloudflare/index.js
function createCloudflareRelayAdapter(...args) {
  return new CloudflareRelayAdapter().open(...args);
}
var CloudflareRelayAdapter = class {
  #healthPath;
  #socketPath;
  #worker;
  open({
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
    const OWNER = this;
    this.#healthPath = healthPath;
    this.#socketPath = socketPath;
    if (typeof durableObjectBase !== "function" || !binding || typeof selectRoom !== "function" || typeof createCore !== "function" || typeof readHealth !== "function") {
      throw new TypeError("Invalid Cloudflare relay adapter options");
    }
    class Room extends durableObjectBase {
      constructor(ctx, env) {
        super(ctx, env);
        this.runtime = createRelayRuntime({
          createCore: () => createCore(env),
          tickMs,
          onError,
          schedule,
          cancel
        });
      }
      fetch(request) {
        const PATH = new URL(request.url).pathname;
        if (!OWNER.#isRoute(PATH)) {
          return new Response("Not found", { status: 404 });
        }
        if (request.method !== "GET") {
          return new Response("GET required", { status: 405 });
        }
        if (PATH === OWNER.#healthPath) {
          try {
            const HEALTH = readHealth(this.runtime.inspect(), this.env);
            return OWNER.#healthResponse(HEALTH, HEALTH.available ? 200 : 503);
          } catch {
            return OWNER.#healthResponse({ available: false }, 503);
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
    this.#worker = {
      fetch(request, env) {
        if (!OWNER.#isRoute(new URL(request.url).pathname)) {
          return new Response("Not found", { status: 404 });
        }
        const NAMESPACE = env[binding];
        const LOCATION = selectRoom(request, env);
        const ID = NAMESPACE.idFromName(LOCATION.name);
        const STUB = LOCATION.locationHint ? NAMESPACE.get(ID, { locationHint: LOCATION.locationHint }) : NAMESPACE.get(ID);
        return STUB.fetch(request);
      }
    };
    return { Room, worker: this.#worker };
  }
  #isRoute(path) {
    return path === this.#healthPath || path === this.#socketPath;
  }
  #healthResponse(body, status) {
    return Response.json(body, {
      status,
      headers: { "access-control-allow-origin": "*", "cache-control": "no-store" }
    });
  }
};
export {
  createCloudflareGroupMatchmakingAdapter,
  createCloudflareMatchmakingAdapter,
  createCloudflareRelayAdapter
};
