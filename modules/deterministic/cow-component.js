const NUMERIC_ARRAYS = new Set([
    Int8Array,
    Uint8Array,
    Uint8ClampedArray,
    Int16Array,
    Uint16Array,
    Int32Array,
    Uint32Array,
    Float32Array,
    Float64Array,
]);

/**
 * 같은 시점에 바뀌는 숫자 필드를 한 행에 두고, 연속한 blockSize개 행을 함께 복사합니다.
 * id는 게임이 정하는 고정 슬롯입니다. 슬롯 재사용 시 생존 여부와 세대도 게임에서 복원하세요.
 * snapshot()은 O(1)이며 이후 첫 쓰기에서 참조 표와 해당 블록을 복사합니다.
 * @param {object} options
 * @param {number} options.capacity 슬롯 수
 * @param {number} [options.width=1] 슬롯당 숫자 개수
 * @param {number} [options.blockSize=32] 블록당 슬롯 수 (바이트 수가 아님)
 * @param {Function} [options.ArrayType=Float64Array] Number 기반 TypedArray 생성자
 */
export function createCowComponent({
    capacity,
    width = 1,
    blockSize = 32,
    ArrayType: arrayType = Float64Array,
}) {
    if (!NUMERIC_ARRAYS.has(arrayType)) {
        throw new TypeError('ArrayType must be a numeric TypedArray constructor');
    }
    const BYTE_LENGTH = capacity * width * arrayType.BYTES_PER_ELEMENT;
    for (const SIZE of [capacity, width, blockSize, BYTE_LENGTH]) {
        if (!Number.isSafeInteger(SIZE) || SIZE < 1) {
            throw new RangeError(
                'Component dimensions and byte length must be positive safe integers',
            );
        }
    }

    // 블록은 소유 토큰만 기억합니다. 이전 표를 가리키면 만료된 틱까지 연쇄 보관됩니다.
    let owner = {};
    let blocks = Array.from({ length: Math.ceil(capacity / blockSize) }, (_unused, index) => ({
        owner,
        values: new arrayType(Math.min(blockSize, capacity - index * blockSize) * width),
    }));
    // 핸들이 히스토리에서 빠지면 해당 표도 회수 가능합니다. 배열을 공개하면 set을 우회할 수 있습니다.
    const TABLES = new WeakMap();
    let copiedBlocks = 0;
    let copiedBytes = 0;

    function saved(handle) {
        const TABLE = TABLES.get(handle);
        if (!TABLE) {
            throw new TypeError('Expected a snapshot from this component');
        }
        return TABLE;
    }

    function offset(id, field) {
        if (
            !Number.isInteger(id) ||
            id < 0 ||
            id >= capacity ||
            !Number.isInteger(field) ||
            field < 0 ||
            field >= width
        ) {
            throw new RangeError('Component slot or field out of range');
        }
        return (id % blockSize) * width + field;
    }

    return {
        byteLength: BYTE_LENGTH,
        /** 현재 슬롯의 숫자 하나를 읽습니다. */
        get(id, field = 0) {
            const OFFSET = offset(id, field);
            return blocks[Math.floor(id / blockSize)].values[OFFSET];
        },
        /** 최초 쓰기에만 복사합니다. 값의 반올림과 범위 변환은 지정한 TypedArray 규칙을 따릅니다. */
        set(id, field, value) {
            const OFFSET = offset(id, field);
            if (typeof value !== 'number') {
                throw new TypeError('Component value must be a number');
            }
            const INDEX = Math.floor(id / blockSize);
            if (!owner) {
                blocks = blocks.slice();
                owner = {};
            }
            let block = blocks[INDEX];
            if (block.owner !== owner) {
                block = { owner, values: block.values.slice() };
                blocks[INDEX] = block;
                copiedBlocks++;
                copiedBytes += block.values.byteLength;
            }
            block.values[OFFSET] = value;
        },
        /** 이 인스턴스에서만 유효한 불변 핸들입니다. 전송에는 copyValues를 사용하세요. */
        snapshot() {
            const HANDLE = Object.freeze({});
            TABLES.set(HANDLE, blocks);
            owner = null;
            return HANDLE;
        },
        /** 복원 직후의 첫 쓰기도 새 분기입니다. 같은 핸들로 여러 번 재실행할 수 있습니다. */
        restore(handle) {
            blocks = saved(handle);
            owner = null;
        },
        /** 합류 요청 등에서 보관 중인 시점의 전체 값을 슬롯 순으로 독립 복사합니다. */
        copyValues(handle) {
            const RESULT = new arrayType(capacity * width);
            let start = 0;
            for (const BLOCK of saved(handle)) {
                RESULT.set(BLOCK.values, start);
                start += BLOCK.values.length;
            }
            return RESULT;
        },
        /** 누적 COW 복사량입니다. 참조 표와 전송용 복사는 제외하며 롤백해도 감소하지 않습니다. */
        get copiedBlocks() {
            return copiedBlocks;
        },
        get copiedBytes() {
            return copiedBytes;
        },
    };
}
