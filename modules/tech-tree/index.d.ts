export type TechState = 'owned' | 'locked' | 'available' | 'waiting';
export const TECH_STATES: readonly TechState[];

export interface TechNode {
    id: string;
    /** 분류. 탭 하나가 되고, 배치는 분류 안의 requires로만 계산합니다. */
    branch: string;
    /** 최대 단계(1 이상). */
    max: number;
    /** 선행 노드 id. 모두 1단계 이상이어야 열립니다. 없으면 빈 배열. */
    requires: string[];
    /** 비용·설명 같은 게임 필드는 그대로 콜백에 전달됩니다. */
    [field: string]: unknown;
}

export interface TechNavigation {
    snapshot(): { screen: string; item?: string; query?: unknown };
    replace(route: { screen: string; item?: string; query?: unknown }): void;
    subscribe(listener: (route: { screen: string; item?: string }) => void): () => void;
}

export interface TechCheck {
    ok: boolean;
    [field: string]: unknown;
}

/** 모든 문구는 게임(i18n)이 소유합니다. */
export interface TechText {
    branch(branch: string): string;
    name(node: TechNode): string;
    /** 노드 배지·aria-label에 쓰는 상태 문구(예: "투자 가능 · 0/3"). */
    state(state: TechState, node: TechNode, level: number): string;
    /** 구매 버튼 문구. */
    buy(state: TechState, node: TechNode, check: TechCheck | null): string;
    /** 상세 아래 이유 문구(왜 못 사는지·사도 되는지). */
    reason(state: TechState, node: TechNode, check: TechCheck | null): string;
    /** 선행 조건 칩 문구(예: "✓ 습득: 굵은 바늘"). */
    prerequisite(required: TechNode, met: boolean): string;
    /** 상세 머리의 단계 문구(예: "1/3"). */
    level(node: TechNode, level: number): string;
    /** 트리 패널의 접근성 이름. */
    map(): string;
    /** 탐색기에서 현재 가능한 연구 개수를 포함한 목록 제목. */
    ready?(count: number): string;
    /** 연구 바에 표시할 짧은 이름. 전체 이름은 접근성 라벨과 팝업에 사용합니다. */
    shortName?(node: TechNode): string;
    readyEmpty?(): string;
    closeDetail?(): string;
    fit?(): string;
    miniMap?(): string;
    /** 현재 구매 확인 정보에서 실제 비용을 표시합니다. */
    cost?(node: TechNode, check: TechCheck): string;
}

export type TechRootPosition =
    | 'auto'
    | 'center'
    | 'top'
    | 'bottom'
    | 'left'
    | 'right'
    | 'top-left'
    | 'top-right'
    | 'bottom-left'
    | 'bottom-right';

export type TechPortSide = 'top' | 'bottom' | 'left' | 'right';

export interface TechExplorerLayout {
    width: number;
    height: number;
    nodeSize: number;
    /** 모든 노드의 좌측 위 위치. */
    positions: Readonly<Record<string, { x: number; y: number }>>;
    regions?: ReadonlyArray<{
        label: string;
        x: number;
        y: number;
        width: number;
        height: number;
        tone?: string;
    }>;
    ports?: ReadonlyArray<{
        from: string;
        to: string;
        fromSide: TechPortSide;
        toSide: TechPortSide;
    }>;
    /** 평행 연결선 중심 사이의 최소 거리. 지도 좌표 단위입니다. */
    minSpacing?: number;
}

export interface TechExplorer {
    /** 모든 노드를 담는 단일 지도 위치와 표시 영역. */
    layout: TechExplorerLayout;
    /** 호출할 때마다 동일한 모양의 새 아이콘 요소를 돌려줍니다. */
    renderIcon(node: TechNode): Element;
    /** 좁은 화면에서 전체 맞춤 버튼 표시. 기본 false. */
    showFitOnMobile?: boolean;
    /** 게임의 선택/확정 효과음을 연결할 수 있습니다. */
    onCue?(kind: 'focus' | 'purchase', node: TechNode): void;
}

export interface TechTreeOptions {
    root: HTMLElement;
    navigation: TechNavigation;
    /** `#/<screen>/<id>`의 화면 이름. */
    screen: string;
    nodes: TechNode[];
    /** 처음 보기와 Home 동작. 기본 root. fit은 현재 분류의 모든 노드를 보여 줍니다. */
    initialView?: 'root' | 'fit';
    /** 처음 보기에 루트 그룹을 맞출 위치. 기본 auto(세로는 위, 가로는 왼쪽). */
    rootPosition?: TechRootPosition;
    /** 노드의 현재 단계(0 이상). */
    level(id: string): number;
    /** 선행 조건을 갖춘 노드를 지금 살 수 있는지. 포인트·재화 규칙은 게임 소유. */
    canBuy(node: TechNode): TechCheck;
    /** 구매를 실행합니다. 모듈은 레벨을 바꾸지 않으므로 게임이 저장한 뒤 `refresh()`를 부릅니다. */
    onBuy(id: string): void;
    /** 노드 버튼 안의 이름과 설명. 탐색기의 아이콘은 별도 renderIcon이 공급합니다. */
    renderNode(node: TechNode, element: HTMLElement): void;
    /** 선택한 노드의 상세 본문(선택이 바뀔 때만 부릅니다). */
    renderDetail(node: TechNode, element: HTMLElement): void;
    text: TechText;
    explorer?: TechExplorer;
}

export interface TechTree {
    refresh(): void;
    readonly selected: string;
    stateOf(id: string): TechState;
    select(id: string): void;
    /** 지도에서 노드가 읽히는 배율로 이동합니다. */
    locate(id: string, options?: { write?: boolean }): void;
    /** 게임에서 구매를 확정한 후 해당 레벨의 완료 효과를 알립니다. 기본값은 현재 레벨입니다. */
    notifyPurchase(id: string, level?: number): void;
    /** 현재 분류의 모든 노드가 화면에 들어오도록 맞춥니다. */
    fit(): void;
    dispose(): void;
}

export function createTechTree(options: TechTreeOptions): TechTree;
