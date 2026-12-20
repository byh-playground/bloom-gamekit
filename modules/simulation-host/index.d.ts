export type SimulationMode = 'shared' | 'transfer' | 'inline';
export type FrameCallback = (frame: Uint8Array) => void;

export interface SimulationIO<Event> {
    publish(write: FrameCallback): boolean;
    emit(event: Event): void;
    emitFrameBoundary(event: Event): void;
}

export interface SimulationRuntime<Command> {
    command(command: Command): void;
    close(): void;
}

export type SimulationFactory<Init, Command, Event> = (
    io: SimulationIO<Event>,
    init: Init,
) => SimulationRuntime<Command>;

export interface SimulationHostOptions<Init, Command, Event> {
    workerUrl?: string | URL;
    runtimeModuleUrl: string | URL;
    init?: Init;
    frameBytes: number;
    mode?: SimulationMode | 'auto';
    startupTimeoutMs?: number;
    onEvent?: (event: Event) => void;
    onError?: (error: Error) => void;
}

export interface SimulationHost<Command> {
    readonly mode: SimulationMode;
    send(command: Command): boolean;
    readFrame(visit: FrameCallback): boolean;
    close(): Promise<void>;
}

export function createSimulationHost<Init = unknown, Command = unknown, Event = unknown>(
    options: SimulationHostOptions<Init, Command, Event>,
): Promise<SimulationHost<Command>>;
export function installSimulationWorker(): void;

import type { Transport, TransportState } from '../transport/index.js';

export type SimulationPacketEnvelope = { type: 'gamekit-simulation-packet-v1'; id: string } & (
    | { kind: 'state'; state: TransportState }
    | { kind: 'packet'; seq: number; bytes: Uint8Array }
    | { kind: 'send'; seq: number; bytes: Uint8Array }
    | { kind: 'sent' | 'received'; seq: number }
    | { kind: 'release' }
);

export interface SimulationPacketOptions {
    id: string;
    post(message: SimulationPacketEnvelope): boolean | void;
    maxInFlightBytes?: number;
}

export interface SimulationPacketEndpoint {
    receive(message: unknown): boolean;
    close(): void;
}

export interface SimulationPacketTransport extends Transport, SimulationPacketEndpoint {
    readonly state: TransportState;
    readonly bufferedAmount: number;
    send(packet: Uint8Array | ArrayBuffer): boolean;
    subscribeStatus(listener: (state: TransportState) => void): () => void;
    close(): void;
}

export function createSimulationPacketTransport(
    options: SimulationPacketOptions,
): SimulationPacketTransport;
export function bindSimulationPacketTransport(
    options: SimulationPacketOptions & {
        transport: Transport;
        onError?: (error: Error) => void;
    },
): SimulationPacketEndpoint;
