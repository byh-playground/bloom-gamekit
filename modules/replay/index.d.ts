/** replay 공개 계약. 타입 전용 참조는 런타임 의존성을 만들지 않습니다. */
import type { Command, PlayerId, SimulationAdapter } from '../rollback/index.js';
export interface Replay {
    version: string;
    simulationVersion: string;
    seed: number;
    players: PlayerId[];
    inputSize: number;
    tickRate: number;
    initialState: Uint8Array;
    /** 입력이 바뀐 tick만: [tick 차이 LEB128][players 순번][inputSize 바이트]. 모든 참가자는 tick 0에 항목이 있다. */
    inputChanges: Uint8Array;
    /** 실행된 명령. tick은 이 기록의 로컬 tick이다. */
    commands: (Command & { tick: number; playerId: PlayerId })[];
    /** 기록된 tick 수. */
    tick: number;
    /** RoomSession 구간: adapter가 받은 전역 tick의 시작(기본 0)과 roster 세대. */
    baseTick?: number;
    membershipEpoch?: number;
    hash: number;
    truncated: boolean;
}
export function playReplay(options: { adapter: SimulationAdapter; replay: Replay; simulationVersion?: string }): {
    tick: number;
    hash: number;
};

export function replayChanges(
    segment: Pick<Replay, 'inputChanges' | 'players' | 'tick' | 'inputSize'>,
): IterableIterator<{ tick: number; player: number; input: Uint8Array }>;
type StoredBytes = Uint8Array | { $bytes: string };
type TimelineSegment = Pick<Replay, 'players' | 'tick' | 'inputSize' | 'tickRate' | 'baseTick'> & {
    inputChanges: StoredBytes;
    commands: { tick: number; playerId: PlayerId; payload: StoredBytes }[];
    truncated?: boolean;
};
export type TimelineReplay = TimelineSegment | { segments: TimelineSegment[]; truncated?: boolean };
export interface ReplayEvent {
    time: number;
    tick: number;
    action: boolean;
}
export interface ReplayInputEvent extends ReplayEvent {
    player: number;
    data: Uint8Array;
}
export interface ReplayLabelEvent extends ReplayEvent {
    label: string;
}
export interface ReplayTimeline<Event extends ReplayEvent> {
    seconds: number;
    events: Event[];
    truncated: boolean;
}
export function replayTimeline(replay: TimelineReplay): ReplayTimeline<ReplayInputEvent>;
/** GameReplayRecorder 기록만 해제하고, 다른 형식은 그대로 반환한다. */
export function decodeGameReplay(replay: unknown): Promise<unknown>;
export interface ReplayRecord<Data = TimelineReplay> {
    id: string;
    mode: string;
    build: string;
    recordedAt: number;
    replay: Data;
}
export interface ReplayRenderer<Data, Result> {
    simulate(record: ReplayRecord<Data>): Result | Promise<Result>;
    draw(canvas: OffscreenCanvas, result: Result, seconds: number): void;
    width: number;
    height: number;
    legend?: string;
}
export function installReplayPlayer<Result>(
    options: ReplayRenderer<TimelineReplay, Result> & {
        describe(event: ReplayInputEvent, record: ReplayRecord): string;
    },
): void;
export function installReplayPlayer<Data, Result>(
    options: ReplayRenderer<Data, Result> & {
        timeline(record: ReplayRecord<Data>): ReplayTimeline<ReplayLabelEvent>;
    },
): void;
