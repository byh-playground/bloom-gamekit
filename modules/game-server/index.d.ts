export interface AuthoritativeWorld<Id, Input, Snapshot> {
    join(id: Id): void;
    leave(id: Id): void;
    tick(inputs: ReadonlyMap<Id, Readonly<Input>>): void;
    snapshot(id: Id): Snapshot | null | undefined;
    dispose(): void;
}

export interface AuthoritativeSessionOptions<Id, Input, Packet, Snapshot> {
    world: AuthoritativeWorld<Id, Input, Snapshot>;
    createInput(): Input;
    mergeInput(current: Input, packet: Packet): void;
    resetInput(current: Input): void;
    consumeInput(current: Input): void;
    inputTimeoutMs?: number;
}

export interface AuthoritativeSession<Id, Packet, Snapshot> {
    readonly size: number;
    join(id: Id, nowMs: number): boolean;
    leave(id: Id): boolean;
    receive(id: Id, seq: number, packet: Packet, nowMs: number): boolean;
    lastReceivedAt(id: Id): number | undefined;
    step(nowMs: number): void;
    snapshot(id: Id): { snapshot: Snapshot; ackSeq: number } | null;
    dispose(): void;
}

export function createAuthoritativeSession<Id, Input, Packet, Snapshot>(
    options: AuthoritativeSessionOptions<Id, Input, Packet, Snapshot>,
): AuthoritativeSession<Id, Packet, Snapshot>;

export function createStarRelayClock(options: { tickRate: number; inputRelayHz?: number }): Readonly<{
    sealHz: number;
    inputRelayHz: number;
    tickMs: number;
    schedule(pulse: (due?: number) => void): { stop(): void };
    cancel(deadline: { stop(): void }): void;
    createPulse(callbacks: { forwardInputs(): void; sealTick(): void }): (due?: number) => void;
}>;

export interface RelayCore<Socket> {
    readonly size: number;
    connect(socket: Socket): boolean;
    pulse(due?: number): void;
    close(): void;
}
export function createRelayRuntime<
    Socket,
    Core extends RelayCore<Socket>,
    Timer = ReturnType<typeof setInterval>,
>(options: {
    createCore(): Core;
    tickMs: number;
    onError?(error: unknown): void;
    schedule?(pulse: (due?: number) => void, tickMs: number): Timer;
    cancel?(timer: Timer): void;
}): {
    connect(socket: Socket): boolean;
    inspect(): Core;
    close(): void;
};

export interface ChannelLease {
    ticket: string;
    expiresAt: number;
}
export interface PartyLease {
    tickets: string[];
    expiresAt: number;
}
export interface ChannelSeatOptions {
    capacity: number;
    reservationMs?: number;
    reconnectMs?: number;
    now?(): number;
    token?(): string;
}
export type ChannelSeatResumeResult =
    { status: 'resumed'; connection: string } | { status: 'already-connected' } | { status: 'invalid-session' };

export interface ChannelSeats {
    readonly size: number;
    reserve(): ChannelLease | null;
    reserveParty(size: number): PartyLease | null;
    cancelParty(tickets: readonly string[]): number;
    claim(ticket: string): { connection: string } | null;
    tryResume(ticket: string): ChannelSeatResumeResult;
    resume(ticket: string): { connection: string } | null;
    disconnect(ticket: string, connection: string, options?: { hold?: boolean }): boolean;
    cancel(ticket: string): boolean;
}
export interface ChannelRoute {
    readonly channelId: string;
    readonly instanceId: string;
}
export interface ChannelInstancePort {
    id: string;
    maxChannels: number;
    open(channelId: string): void | Promise<void>;
    reserve(channelId: string): ChannelLease | null | Promise<ChannelLease | null>;
    reserveParty?(channelId: string, size: number): PartyLease | null | Promise<PartyLease | null>;
    reserveIfReset?(channelId: string): ChannelLease | null | Promise<ChannelLease | null>;
    retire(channelId: string): boolean | Promise<boolean>;
}
export interface RecoverableChannelSeats extends ChannelSeats {
    /** Private RAM only: serialized bearer tickets must not be persisted or logged. */
    captureRecovery(boundary: { roomId: string; epoch: number }): string;
}
export function createChannelSeats(options: ChannelSeatOptions): RecoverableChannelSeats;
export function restoreChannelSeats(
    raw: string,
    proof: {
        roomId: string;
        epoch: number;
        nextEpoch: number;
        cutoffAt: number;
        sha256: string;
        options: ChannelSeatOptions;
    },
): Promise<RecoverableChannelSeats>;

export type RoomCutoverBoundary = Readonly<{ roomId: string; epoch: number; through: number }>;
export type RoomCutoverChallenge = Readonly<{ roomId: string; epoch: number; nonce: string }>;
export type RoomCutoverClosure = RoomCutoverBoundary & RoomCutoverChallenge;
export type RoomCutoverOwner<Identity> = Readonly<{ roomId: string; epoch: number; identity: Identity }>;
export interface ExactRoomCutoverPort<Identity, Proof, Closure extends RoomCutoverClosure> {
    readOwner(): RoomCutoverOwner<Identity> | null;
    sendChallenge(owner: RoomCutoverOwner<Identity>, challenge: RoomCutoverChallenge): boolean;
    proveTerminal(owner: RoomCutoverOwner<Identity>, closure: Closure): Proof | null;
    fenceOwner(owner: RoomCutoverOwner<Identity>): boolean;
    prepareSuccessor(
        boundary: RoomCutoverBoundary,
        nextEpoch: number,
        proof: Proof,
        signal: AbortSignal,
    ): ({ publish(): boolean; abort?(): void } | null) | Promise<{ publish(): boolean; abort?(): void } | null>;
}
export class ExactRoomCutover<Identity, Proof, Closure extends RoomCutoverClosure = RoomCutoverClosure> {
    constructor(options: {
        port: ExactRoomCutoverPort<Identity, Proof, Closure>;
        now(): number;
        nonce(): string;
        timeoutMs?: number;
    });
    readonly phase: 'open' | 'requested' | 'frozen' | 'restoring' | 'resumed' | 'failed-closed';
    request(): RoomCutoverChallenge | false;
    expire(): boolean;
    accept(sender: Identity, closure: Closure): RoomCutoverBoundary | null;
    resume(
        nextEpoch: number,
    ): Promise<
        | Readonly<{ status: 'resumed'; epoch: number; boundary: RoomCutoverBoundary }>
        | Readonly<{ status: 'unavailable' | 'failed-closed' }>
    >;
}
export function createChannelDirectory(options: {
    instances: ChannelInstancePort[];
    maxChannels: number;
    mode?: 'single' | 'auto';
    nextChannelId?(): string;
    placements?: ChannelRoute[];
    selectInstance?(candidates: { id: string; channels: number; maxChannels: number }[]): string | undefined;
}): {
    ready: Promise<void>;
    registerInstance(port: ChannelInstancePort): Promise<void>;
    setAccepting(instanceId: string, accepting: boolean): Promise<boolean>;
    assign(options: {
        partySize: number;
        previousChannelId?: string;
    }): Promise<({ status: 'assigned'; route: ChannelRoute } & PartyLease) | { status: 'full' | 'unavailable' }>;
    assign(options?: {
        previousChannelId?: string;
    }): Promise<({ status: 'assigned'; route: ChannelRoute } & ChannelLease) | { status: 'full' | 'unavailable' }>;
    route(channelId: string): ChannelRoute | null;
    list(): ChannelRoute[];
    retire(channelId: string): Promise<boolean>;
};
export function createMemoryChannelInstance<Runtime extends { close(): void }>(options: {
    id: string;
    maxChannels: number;
    createChannel(channelId: string): Runtime;
    seatOptions: ChannelSeatOptions;
}): ChannelInstancePort & {
    reserveParty(channelId: string, size: number): PartyLease | null;
    get(channelId: string): { runtime: Runtime; seats: ChannelSeats } | null;
};

export interface GroupQueueProfile {
    gameCode: string;
    mode?: string;
    capacity: number;
    minHumans?: number;
    allowBotFill?: boolean;
    countdownMs?: number;
}
export function createGroupMatchmaker(options: {
    profiles: readonly GroupQueueProfile[];
    maxConnections?: number;
    joinMs?: number;
    waitMs?: number;
    acceptMs?: number;
}): {
    readonly size: number;
    status(queue: { gameCode: string; version: string; mode?: string }): {
        waiting: boolean;
        count: number;
        capacity: number;
    } | null;
    connect(
        socket: Pick<
            WebSocket,
            'addEventListener' | 'removeEventListener' | 'readyState' | 'bufferedAmount' | 'send' | 'close'
        >,
        options?: { playerId?: string },
    ): boolean;
    close(): void;
};

export function createOneToOneMatchmaker(options: {
    games: readonly string[];
    maxConnections?: number;
    joinMs?: number;
    waitMs?: number;
    acceptMs?: number;
}): {
    readonly size: number;
    hasWaiting(queue: { gameCode: string; version: string; mode?: string }): boolean | null;
    connect(
        socket: Pick<
            WebSocket,
            'addEventListener' | 'removeEventListener' | 'readyState' | 'bufferedAmount' | 'send' | 'close'
        >,
        options?: { playerId?: string },
    ): boolean;
    close(): void;
};

export function createPartyChains(options: { capacity: number }): {
    members(id: string): readonly string[];
    canConnect(a: string, b: string): boolean;
    connect(a: string, b: string): boolean;
    leave(id: string): boolean;
    dissolve(id: string): boolean;
};
export function createReadyRoom(options: { members: string[]; countdownMs?: number; now?: () => number }): {
    toggle(id: string): boolean;
    unready(id: string): boolean;
    leave(id: string): boolean;
    reset(): void;
    start(): boolean;
    snapshot(): { members: string[]; ready: string[]; remainingMs: number | null };
};
export interface RoomProfile {
    minPlayers: number;
    maxPlayers: number;
    actions: string[];
    startAction?: string;
}
export function selectRoomProfile<T extends RoomProfile>(rooms: T[], count: number): T | null;
