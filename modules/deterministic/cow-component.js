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
export function createCowComponent(options, ...args) {
    return new CowComponent().open(options, ...args);
}
class CowComponent {
    #capacity;
    #width;
    #blockSize;
    #arrayType;
    #byteLength;
    #owner;
    #blocks;
    #tables;
    #copiedBlocks;
    #copiedBytes;
    open({ capacity, width = 1, blockSize = 32, ArrayType: arrayType = Float64Array }) {
        const OWNER = this;
        this.#capacity = capacity;
        this.#width = width;
        this.#blockSize = blockSize;
        this.#arrayType = arrayType;

        if (!NUMERIC_ARRAYS.has(this.#arrayType)) {
            throw new TypeError('ArrayType must be a numeric TypedArray constructor');
        }
        this.#byteLength = this.#capacity * this.#width * this.#arrayType.BYTES_PER_ELEMENT;
        for (const SIZE of [this.#capacity, this.#width, this.#blockSize, this.#byteLength]) {
            if (!Number.isSafeInteger(SIZE) || SIZE < 1) {
                throw new RangeError('Component dimensions and byte length must be positive safe integers');
            }
        }

        // 블록은 소유 토큰만 기억합니다. 이전 표를 가리키면 만료된 틱까지 연쇄 보관됩니다.
        this.#owner = {};
        this.#blocks = Array.from({ length: Math.ceil(this.#capacity / this.#blockSize) }, (_unused, index) => ({
            owner: this.#owner,
            values: new this.#arrayType(
                Math.min(this.#blockSize, this.#capacity - index * this.#blockSize) * this.#width,
            ),
        }));
        // 핸들이 히스토리에서 빠지면 해당 표도 회수 가능합니다. 배열을 공개하면 set을 우회할 수 있습니다.
        this.#tables = new WeakMap();
        this.#copiedBlocks = 0;
        this.#copiedBytes = 0;

        return {
            byteLength: this.#byteLength,
            /** 현재 슬롯의 숫자 하나를 읽습니다. */
            get: this.#get,
            /** 최초 쓰기에만 복사합니다. 값의 반올림과 범위 변환은 지정한 TypedArray 규칙을 따릅니다. */
            set: this.#set,
            /** 이 인스턴스에서만 유효한 불변 핸들입니다. 전송에는 copyValues를 사용하세요. */
            snapshot: this.#snapshot,
            /** 복원 직후의 첫 쓰기도 새 분기입니다. 같은 핸들로 여러 번 재실행할 수 있습니다. */
            restore: this.#restore,
            /** 합류 요청 등에서 보관 중인 시점의 전체 값을 슬롯 순으로 독립 복사합니다. */
            copyValues: this.#copyValues,
            /** 누적 COW 복사량입니다. 참조 표와 전송용 복사는 제외하며 롤백해도 감소하지 않습니다. */
            get copiedBlocks() {
                return OWNER.#copiedBlocks;
            },
            get copiedBytes() {
                return OWNER.#copiedBytes;
            },
        };
    }
    #saved(handle) {
        const TABLE = this.#tables.get(handle);
        if (!TABLE) {
            throw new TypeError('Expected a snapshot from this component');
        }
        return TABLE;
    }
    #offset(id, field) {
        if (
            !Number.isInteger(id) ||
            id < 0 ||
            id >= this.#capacity ||
            !Number.isInteger(field) ||
            field < 0 ||
            field >= this.#width
        ) {
            throw new RangeError('Component slot or field out of range');
        }
        return (id % this.#blockSize) * this.#width + field;
    }
    #get = (id, field = 0) => {
        const OFFSET = this.#offset(id, field);
        return this.#blocks[Math.floor(id / this.#blockSize)].values[OFFSET];
    };
    #set = (id, field, value) => {
        const OFFSET = this.#offset(id, field);
        if (typeof value !== 'number') {
            throw new TypeError('Component value must be a number');
        }
        const INDEX = Math.floor(id / this.#blockSize);
        if (!this.#owner) {
            this.#blocks = this.#blocks.slice();
            this.#owner = {};
        }
        let block = this.#blocks[INDEX];
        if (block.owner !== this.#owner) {
            block = { owner: this.#owner, values: block.values.slice() };
            this.#blocks[INDEX] = block;
            this.#copiedBlocks++;
            this.#copiedBytes += block.values.byteLength;
        }
        block.values[OFFSET] = value;
    };
    #snapshot = () => {
        const HANDLE = Object.freeze({});
        this.#tables.set(HANDLE, this.#blocks);
        this.#owner = null;
        return HANDLE;
    };
    #restore = (handle) => {
        this.#blocks = this.#saved(handle);
        this.#owner = null;
    };
    #copyValues = (handle) => {
        const RESULT = new this.#arrayType(this.#capacity * this.#width);
        let start = 0;
        for (const BLOCK of this.#saved(handle)) {
            RESULT.set(BLOCK.values, start);
            start += BLOCK.values.length;
        }
        return RESULT;
    };
}
