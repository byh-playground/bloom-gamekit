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
