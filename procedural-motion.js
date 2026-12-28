// modules/deterministic/libm.generated.js
/*!
MIT License

Copyright (c) 2026 The Hopple authors

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

------------------------------------------------------------------------------

The functions in src/math.ts are a port of the FreeBSD msun library, by way of
musl and Rust's libm, and carry its notice:

Copyright (C) 1993 by Sun Microsystems, Inc. All rights reserved.

Developed at SunPro, a Sun Microsystems, Inc. business.
Permission to use, copy, modify, and distribute this
software is freely granted, provided that this notice
is preserved.
*/
var f64 = /* @__PURE__ */ new Float64Array(1);
var u32 = new Uint32Array(f64.buffer);
var LITTLE = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
var HI = LITTLE ? 1 : 0;
var LO = LITTLE ? 0 : 1;
function high(x) {
  f64[0] = x;
  return u32[HI];
}
function fromWords(hi, lo) {
  u32[HI] = hi;
  u32[LO] = lo;
  return f64[0];
}
var POW2 = /* @__PURE__ */ new Float64Array(2099);
POW2[1074] = 1;
for (let i = 1075; i < 2099; i++) POW2[i] = POW2[i - 1] * 2;
for (let i = 1073; i >= 0; i--) POW2[i] = POW2[i + 1] / 2;
/*!
* @hopple/deterministic's math is a port of the FreeBSD msun library, by way
* of musl and Rust's libm, and carries its notice:
*
* Copyright (C) 1993 by Sun Microsystems, Inc. All rights reserved.
*
* Developed at SunPro, a Sun Microsystems, Inc. business.
* Permission to use, copy, modify, and distribute this
* software is freely granted, provided that this notice
* is preserved.
*/
var X1P1023 = fromWords(2145386496, 0);
var X1P_1022 = fromWords(1048576, 0);
var X1P_120 = fromWords(946864128, 0);
var SPLIT = 134217729;
var X1P700 = fromWords(1806696448, 0);
var X1P_700 = fromWords(338690048, 0);
function hypot2(x, y) {
  x = Math.abs(x);
  y = Math.abs(y);
  if (x === Infinity || y === Infinity) return Infinity;
  if (x !== x || y !== y) return NaN;
  if (x < y) {
    const swap = x;
    x = y;
    y = swap;
  }
  if (y === 0) return x;
  const ex = high(x) >>> 20;
  const ey = high(y) >>> 20;
  if (ex - ey > 64) return x + y;
  let z = 1;
  if (ex > 1533) {
    z = X1P700;
    x *= X1P_700;
    y *= X1P_700;
  } else if (ey < 573) {
    z = X1P_700;
    x *= X1P700;
    y *= X1P700;
  }
  let c = x * SPLIT;
  const xhi = x - c + c;
  const xlo = x - xhi;
  const hx = x * x;
  const lx = xhi * xhi - hx + 2 * xhi * xlo + xlo * xlo;
  c = y * SPLIT;
  const yhi = y - c + c;
  const ylo = y - yhi;
  const hy = y * y;
  const ly = yhi * yhi - hy + 2 * yhi * ylo + ylo * ylo;
  return z * Math.sqrt(ly + lx + hy + hx);
}
function hypot(...values) {
  if (values.length === 2) return hypot2(+values[0], +values[1]);
  let sum = 0;
  for (const value of values) sum = hypot2(sum, +value);
  return sum;
}
var KLN2 = fromWords(1083580518, 354082187);
var EXPO2_SCALE = fromWords(2044 << 20, 0);

// modules/procedural-motion/index.js
var ProceduralMotion = class {
  static withinReach(root, foot, reach) {
    return hypot(root.x - foot.x, root.z - foot.z, root.y) < reach;
  }
  static planStep(root, target, reach) {
    const DX = target.x - root.x;
    const DZ = target.z - root.z;
    const LIMIT = Math.sqrt(Math.max(0, reach * reach - root.y * root.y));
    const DISTANCE = hypot(DX, DZ);
    if (DISTANCE > LIMIT) {
      const RATIO = LIMIT / DISTANCE;
      return { x: root.x + DX * RATIO, y: 0, z: root.z + DZ * RATIO };
    }
    return { x: target.x, y: 0, z: target.z };
  }
  static advanceSwing(foot, progress, lift) {
    const S = foot.swing;
    S.t = Math.min(1, S.t + progress);
    const U = S.t * S.t * (3 - 2 * S.t);
    foot.p = {
      x: S.from.x + (S.to.x - S.from.x) * U,
      y: lift * 16 * U * U * (1 - U) * (1 - U),
      z: S.from.z + (S.to.z - S.from.z) * U
    };
    if (S.t === 1) {
      foot.swing = null;
    }
  }
};
function createGait(feet, options1, ...args) {
  return new Gait().open(feet, options1, ...args);
}
var Gait = class {
  #feet;
  #periodMs;
  #lift;
  #threshold;
  #maxReach;
  #stepReach;
  #root;
  #home;
  #state;
  #teams;
  open(feet, { periodMs, lift, threshold, maxReach, stepReach = maxReach, root, home, state = { next: 0 } }) {
    this.#feet = feet;
    this.#periodMs = periodMs;
    this.#lift = lift;
    this.#threshold = threshold;
    this.#maxReach = maxReach;
    this.#stepReach = stepReach;
    this.#root = root;
    this.#home = home;
    this.#state = state;
    if (!(Number.isFinite(this.#periodMs) && this.#periodMs > 0 && Number.isFinite(this.#maxReach) && this.#maxReach >= this.#stepReach && this.#stepReach > 0 && Number.isFinite(this.#lift) && this.#lift >= 0 && Number.isFinite(this.#threshold) && this.#threshold >= 0 && this.#feet.length > 0)) {
      throw new RangeError("발 목록과 보행 설정을 확인하세요.");
    }
    this.#teams = [...new Set(this.#feet.map((f) => f.team))];
    if (!Number.isInteger(this.#state.next) || this.#state.next < 0 || this.#state.next >= this.#teams.length) {
      throw new RangeError("보행 조 순서가 범위를 벗어났습니다.");
    }
    return { canMove: this.#canMove, swinging: this.#swinging, step: this.#step };
  }
  #swinging = () => {
    return this.#feet.some((f) => f.swing);
  };
  #canMove = (proposedRoot) => {
    return this.#feet.every((f) => {
      const P = proposedRoot(f);
      return ProceduralMotion.withinReach(P, f.p, this.#maxReach) && (!f.swing || ProceduralMotion.withinReach(P, f.swing.to, this.#maxReach));
    });
  };
  #needsStep(f) {
    const HOME = (0, this.#home)(f);
    return hypot(HOME.x - f.p.x, HOME.z - f.p.z) > this.#threshold;
  }
  #step = (dtMs, target = this.#home) => {
    if (!Number.isFinite(dtMs) || dtMs < 0) {
      throw new RangeError("경과 시간은 0 이상의 밀리초여야 합니다.");
    }
    const PROGRESS = dtMs / 1e3 / (this.#periodMs / 1e3);
    for (const F of this.#feet) {
      if (F.swing) {
        ProceduralMotion.advanceSwing(F, PROGRESS, this.#lift);
      }
    }
    if (target === null || this.#swinging()) {
      return;
    }
    for (let index = 0; index < this.#teams.length; index++) {
      const TEAM = this.#teams[this.#state.next];
      this.#state.next = (this.#state.next + 1) % this.#teams.length;
      if (!this.#feet.some((f) => f.team === TEAM && this.#needsStep(f))) {
        continue;
      }
      for (const F of this.#feet) {
        if (F.team === TEAM) {
          const TO = ProceduralMotion.planStep((0, this.#root)(F), target(F), this.#stepReach);
          F.swing = { t: 0, from: F.p, to: TO };
        }
      }
      return;
    }
  };
};
export {
  createGait
};
