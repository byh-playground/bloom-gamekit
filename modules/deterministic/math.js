import * as libm from './libm.generated.js';

// DEV-041. 발배구 0.31.23의 같은 경기에서 브라우저 업데이트로 tanh가 달라져 최종 상태가 갈렸다.
// atan2 등으로 만든 입력·관절 목표도 같은 문제가 생기므로 구현 자체를 고정한다. 전역 Math는 건드리지 않는다.
export const DETERMINISTIC_MATH_VERSION = '1';

/** Number 전용. 난수는 시드가 있는 생성기가 소유한다. */
export const DETERMINISTIC_MATH = Object.freeze({
    E: Math.E,
    LN10: Math.LN10,
    LN2: Math.LN2,
    LOG10E: Math.LOG10E,
    LOG2E: Math.LOG2E,
    PI: Math.PI,
    SQRT1_2: Math.SQRT1_2,
    SQRT2: Math.SQRT2,
    abs: Math.abs,
    ceil: Math.ceil,
    clz32: Math.clz32,
    floor: Math.floor,
    fround: Math.fround,
    imul: Math.imul,
    max: Math.max,
    min: Math.min,
    round: Math.round,
    sign: Math.sign,
    sqrt: Math.sqrt,
    trunc: Math.trunc,
    ...libm,
});
