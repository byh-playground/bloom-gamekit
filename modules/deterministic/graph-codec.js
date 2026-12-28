// 참조 동일성을 보존하는 plain-data 그래프 코덱입니다.
//
// createValueCodec는 순환·공유 참조를 거부합니다. 월드 상태가 같은 객체를
// 여러 목록에서 공유하는 게임(곡갱이.io의 돌이 청크 목록과 활성 목록에
// 동시에 있는 형태)은 체크포인트 복원 때 그 동일성이 유지돼야 결정론이
// 이어지므로 이 코덱을 씁니다. 반대로 참조를 ID로 끊는 규율을 이미 쓰는
// 게임(소울모리·핀모리·쌀콩팡)은 이 코덱이 필요 없습니다.
//
// 규칙:
// - 유한수·문자열·불리언·null은 그대로, undefined·NaN·±Infinity는 태그 객체
// - 객체·배열·Map·Set은 첫 방문 순서로 id를 받고 재방문은 { $: 'r', id }
// - 객체 키는 정렬해 내보내므로 같은 상태는 같은 JSON 문자열이 되고,
//   그 문자열이 디싱크 해시 입력으로 그대로 쓰입니다
// 함수·심볼·행동 있는 클래스 인스턴스·WeakMap은 지원하지 않습니다.

class GraphCodec {
    static isPlainObject(value) {
        if (!value || typeof value !== 'object') {
            return false;
        }
        const PROTO = Object.getPrototypeOf(value);
        return PROTO === Object.prototype || PROTO === null;
    }

    static encodeStateGraph(root, { transform } = {}) {
        const IDS = new Map();
        let nextId = 0;

        function encode(value) {
            if (value === undefined) {
                return { [TAG]: 'u' };
            }
            if (value === null || typeof value === 'string' || typeof value === 'boolean') {
                return value;
            }
            if (typeof value === 'number') {
                if (Number.isFinite(value)) {
                    return value;
                }
                return { [TAG]: 'n', v: Number.isNaN(value) ? 'NaN' : value > 0 ? 'Inf' : '-Inf' };
            }
            if (typeof value !== 'object') {
                throw new TypeError('State graph cannot encode ' + typeof value);
            }
            const KNOWN = IDS.get(value);
            if (KNOWN !== undefined) {
                return { [TAG]: 'r', id: KNOWN };
            }
            const ID = nextId++;
            IDS.set(value, ID);
            if (Array.isArray(value)) {
                return { [TAG]: 'a', id: ID, items: value.map(encode) };
            }
            if (value instanceof Map) {
                return {
                    [TAG]: 'm',
                    id: ID,
                    entries: Array.from(value, ([key, entry]) => [encode(key), encode(entry)]),
                };
            }
            if (value instanceof Set) {
                return { [TAG]: 's', id: ID, items: Array.from(value, encode) };
            }
            if (!GraphCodec.isPlainObject(value)) {
                throw new TypeError('State graph only encodes plain objects, arrays, Maps, Sets');
            }
            // 선택적 객체 치환(동일성은 원본 객체 기준): 복원이 재구축할 필드를 뺍니다.
            const SOURCE = transform ? transform(value) : value;
            const FIELDS = {};
            for (const KEY of Object.keys(SOURCE).sort()) {
                if (KEY === TAG) {
                    throw new TypeError('State graph field name "$" is reserved');
                }
                FIELDS[KEY] = encode(SOURCE[KEY]);
            }
            return { [TAG]: 'o', id: ID, fields: FIELDS };
        }

        return encode(root);
    }

    static decodeStateGraph(encoded) {
        const NODES = new Map();

        function decode(value) {
            if (value === null || typeof value !== 'object') {
                return value;
            }
            if (Array.isArray(value)) {
                throw new TypeError('State graph arrays must be tagged');
            }
            const VALUE_TAG = value[TAG];
            if (VALUE_TAG === undefined) {
                const OUT = {};
                for (const KEY of Object.keys(value)) {
                    OUT[KEY] = decode(value[KEY]);
                }
                return OUT;
            }
            switch (VALUE_TAG) {
                case 'u':
                    return undefined;
                case 'n':
                    return value.v === 'NaN' ? NaN : value.v === 'Inf' ? Infinity : -Infinity;
                case 'r': {
                    if (!NODES.has(value.id)) {
                        throw new TypeError('State graph dangling reference');
                    }
                    return NODES.get(value.id);
                }
                case 'a': {
                    const OUT = [];
                    NODES.set(value.id, OUT);
                    for (const ITEM of value.items) {
                        OUT.push(decode(ITEM));
                    }
                    return OUT;
                }
                case 'm': {
                    const OUT = new Map();
                    NODES.set(value.id, OUT);
                    for (const [KEY, ENTRY] of value.entries) {
                        OUT.set(decode(KEY), decode(ENTRY));
                    }
                    return OUT;
                }
                case 's': {
                    const OUT = new Set();
                    NODES.set(value.id, OUT);
                    for (const ITEM of value.items) {
                        OUT.add(decode(ITEM));
                    }
                    return OUT;
                }
                case 'o': {
                    const OUT = {};
                    NODES.set(value.id, OUT);
                    for (const KEY of Object.keys(value.fields)) {
                        OUT[KEY] = decode(value.fields[KEY]);
                    }
                    return OUT;
                }
                default:
                    throw new TypeError('State graph unknown tag ' + VALUE_TAG);
            }
        }

        return decode(encoded);
    }

    // 정규 JSON: 정렬된 키와 안정적인 노드 id 덕에 같은 상태는 클라이언트마다
    // 같은 문자열이 됩니다. 디싱크 해시 입력으로 씁니다.
    static stringifyStateGraph(root, options) {
        return JSON.stringify(GraphCodec.encodeStateGraph(root, options));
    }

    static parseStateGraph(text) {
        return GraphCodec.decodeStateGraph(JSON.parse(text));
    }
}
const ENCODE_STATE_GRAPH = GraphCodec.encodeStateGraph;
const DECODE_STATE_GRAPH = GraphCodec.decodeStateGraph;
const STRINGIFY_STATE_GRAPH = GraphCodec.stringifyStateGraph;
const PARSE_STATE_GRAPH = GraphCodec.parseStateGraph;
export {
    ENCODE_STATE_GRAPH as encodeStateGraph,
    DECODE_STATE_GRAPH as decodeStateGraph,
    STRINGIFY_STATE_GRAPH as stringifyStateGraph,
    PARSE_STATE_GRAPH as parseStateGraph,
};
const TAG = '$';
