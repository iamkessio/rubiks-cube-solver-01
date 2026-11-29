import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// min2phase2.ts — a compact, single-file, synchronous two-phase Rubik's Cube solver.
//
// What this is: a from-scratch reimplementation of the ideas in Chen Shuang's
// min2phase (https://github.com/cs0x7f/min2phase, dual licensed GPLv3 or MIT;
// this file uses the MIT option, copyright (c) 2023 Chen Shuang, full text in
// the README of that repository) built on the coordinate/pruning-table machinery
// of Herbert Kociemba's two-phase algorithm as cubejs 1.3.2 implements it
// (MIT, "Copyright (c) 2013-2017 Petri Lehtinen <petri@digip.org>",
// "Copyright (c) 2018 Ludovic Fernandez"). The tables are built at runtime from
// the cube model, so this file ships no lookup-table blobs: it is small enough
// for the 1 MiB repository limit, needs no install and no network.
//
// min2phase features ported here, in compact form:
//   - two-phase IDA* search with slice/twist, slice/flip and
//     slice/corner-permutation/parity pruning tables;
//   - 6 orientation trials: the 3 choices of UD axis (the rotations about the
//     URF body diagonal, 0/120/240 degrees) times solving the cube or its
//     inverse, as min2phase's TRY_THREE_AXES / TRY_INVERSE do;
//   - pre-moves: single face turns applied first, then solving the result,
//     as min2phase's MAX_PRE_MOVES does (here length 1 only);
//   - probeMin: once a solution is found, keep searching until at least
//     probeMin further phase-2 probes have run, looking for a shorter one.
// Deterministic: every cut-off is a node/probe count, never the wall clock;
// deterministic: count-based cut-offs only, stdlib only.
//
// Usage (Node 22 erasable TypeScript, no imports):
//   import { solveMin2Phase } from './min2phase2.ts';
//   solveMin2Phase('LDDUULLLRUFFRRDBBDBDBUFFDFDFDLBDRFUBURULLBRLRLRFBBURFU', 20, 50);
//   // -> "B2 U B2 L D L2 U2 B L2 B2 D2 F2 B2 D' F2 D2" (16 moves) or null
// solveMin2Phase(facelets54, maxDepth, probeMin, nodeCapPerTrial?, preMoveCap?)
//   facelets54: 54 letters in Kociemba order U R F D L B.
//   maxDepth:   longest solution accepted (half-turn metric).
//   probeMin:   minimum phase-2 probes after the first solution, per trial.
//   nodeCapPerTrial: search nodes allowed per orientation trial (default 2M).
//   preMoveCap: search nodes allowed per pre-move trial (default 500k).
// Returns a space-separated HTM move string, or null when no solution of at
// most maxDepth moves was found within the budgets.

const FACES = 'URFDLB';

// Corners URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB; edges UR, UF, UL, UB, DR,
// DF, DL, DB, FR, FL, BL, BR.
const URF = 0, UFL = 1, ULB = 2, UBR = 3, DFR = 4, DLF = 5, DBL = 6, DRB = 7;
const UR = 0, UF = 1, UL = 2, UB = 3, DR = 4, DF = 5, DL = 6, DB = 7;
const FR = 8, FL = 9, BL = 10, BR = 11;

function f(face: string, n: number): number {
  return 9 * FACES.indexOf(face) + n - 1;
}
const CORNER_FACELET: number[][] = [
  [f('U', 9), f('R', 1), f('F', 3)], [f('U', 7), f('F', 1), f('L', 3)],
  [f('U', 1), f('L', 1), f('B', 3)], [f('U', 3), f('B', 1), f('R', 3)],
  [f('D', 3), f('F', 9), f('R', 7)], [f('D', 1), f('L', 9), f('F', 7)],
  [f('D', 7), f('B', 9), f('L', 7)], [f('D', 9), f('R', 9), f('B', 7)],
];
const EDGE_FACELET: number[][] = [
  [f('U', 6), f('R', 2)], [f('U', 8), f('F', 2)], [f('U', 4), f('L', 2)], [f('U', 2), f('B', 2)],
  [f('D', 6), f('R', 8)], [f('D', 2), f('F', 8)], [f('D', 4), f('L', 8)], [f('D', 8), f('B', 8)],
  [f('F', 6), f('R', 4)], [f('F', 4), f('L', 6)], [f('B', 6), f('L', 4)], [f('B', 4), f('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

/** The six face turns as cubie permutations and orientation changes (U R F D L B). */
const BASIC = [
  { cp: [UBR, URF, UFL, ULB, DFR, DLF, DBL, DRB], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [UB, UR, UF, UL, DR, DF, DL, DB, FR, FL, BL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [DFR, UFL, ULB, URF, DRB, DLF, DBL, UBR], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [FR, UF, UL, UB, BR, DF, DL, DB, DR, FL, BL, UR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [UFL, DLF, ULB, UBR, URF, DFR, DBL, DRB], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [UR, FL, UL, UB, DR, FR, DL, DB, UF, DF, BL, BR], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [URF, UFL, ULB, UBR, DLF, DBL, DRB, DFR], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [UR, UF, UL, UB, DF, DL, DB, DR, FR, FL, BL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [URF, ULB, DBL, UBR, DFR, UFL, DLF, DRB], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [UR, UF, BL, UB, DR, DF, FL, DB, FR, UL, DL, BR], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [URF, UFL, UBR, DRB, DFR, DLF, ULB, DBL], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [UR, UF, UL, BR, DR, DF, DL, BL, FR, FL, UB, DB], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

/** A cube in cubie form: cp, co (8 corners), ep, eo (12 edges). */
export class Cube {
  cp: number[];
  co: number[];
  ep: number[];
  eo: number[];
  constructor(o?: Cube) {
    this.cp = o ? o.cp.slice() : [0, 1, 2, 3, 4, 5, 6, 7];
    this.co = o ? o.co.slice() : [0, 0, 0, 0, 0, 0, 0, 0];
    this.ep = o ? o.ep.slice() : [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    this.eo = o ? o.eo.slice() : [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }
  clone(): Cube {
    return new Cube(this);
  }
  cornerMultiply(m: { cp: number[]; co: number[] }): Cube {
    const cp = new Array(8);
    const co = new Array(8);
    for (let to = 0; to < 8; to++) {
      const from = m.cp[to];
      cp[to] = this.cp[from];
      co[to] = (this.co[from] + m.co[to]) % 3;
    }
    this.cp = cp;
    this.co = co;
    return this;
  }
  edgeMultiply(m: { ep: number[]; eo: number[] }): Cube {
    const ep = new Array(12);
    const eo = new Array(12);
    for (let to = 0; to < 12; to++) {
      const from = m.ep[to];
      ep[to] = this.ep[from];
      eo[to] = (this.eo[from] + m.eo[to]) % 2;
    }
    this.ep = ep;
    this.eo = eo;
    return this;
  }
  /** Applies move number m (face x 3 + power: 0 quarter, 1 half, 2 counter-quarter). */
  turn(m: number): Cube {
    const face = BASIC[(m / 3) | 0];
    for (let k = 0; k <= m % 3; k++) this.cornerMultiply(face).edgeMultiply(face);
    return this;
  }
  apply(moves: number[]): Cube {
    for (const m of moves) this.turn(m);
    return this;
  }
  isSolved(): boolean {
    for (let i = 0; i < 8; i++) if (this.cp[i] !== i || this.co[i] !== 0) return false;
    for (let i = 0; i < 12; i++) if (this.ep[i] !== i || this.eo[i] !== 0) return false;
    return true;
  }
  /** The inverse cube: applying this then its inverse (as a move list) solves it. */
  inverse(): Cube {
    const c = new Cube();
    for (let i = 0; i < 8; i++) {
      c.cp[this.cp[i]] = i;
      c.co[this.cp[i]] = (3 - this.co[i]) % 3;
    }
    for (let i = 0; i < 12; i++) {
      c.ep[this.ep[i]] = i;
      c.eo[this.ep[i]] = this.eo[i];
    }
    return c;
  }
  toFacelets(): string {
    const out = new Array(54);
    for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
    for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + this.co[i]) % 3]] = CORNER_COLOR[this.cp[i]][n];
    for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + this.eo[i]) % 2]] = EDGE_COLOR[this.ep[i]][n];
    return out.join('');
  }
  static fromFacelets(s: string): Cube | null {
    if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
    for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
    const c = new Cube();
    const seenC = new Set<number>();
    for (let i = 0; i < 8; i++) {
      let ori = 0;
      while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
      if (ori === 3) return null;
      const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
      const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
      const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
      if (j < 0 || seenC.has(j)) return null;
      seenC.add(j);
      c.cp[i] = j;
      c.co[i] = ori;
    }
    const seenE = new Set<number>();
    for (let i = 0; i < 12; i++) {
      const a = s[EDGE_FACELET[i][0]];
      const b = s[EDGE_FACELET[i][1]];
      let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
      let o = 0;
      if (j < 0) {
        j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
        o = 1;
      }
      if (j < 0 || seenE.has(j)) return null;
      seenE.add(j);
      c.ep[i] = j;
      c.eo[i] = o;
    }
    if (c.toFacelets() !== s) return null;
    return c;
  }
}

/** The name of move number m: U, U2, U', R, ... */
export function moveName(m: number): string {
  return FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
}

/** Invert a move number (quarter <-> counter-quarter, half stays). */
function invertMove(m: number): number {
  return (m / 3 | 0) * 3 + (2 - (m % 3));
}

/** Invert a move list: reverse order, invert each move. */
function invertMoves(moves: number[]): number[] {
  const out = new Array(moves.length);
  for (let i = 0; i < moves.length; i++) out[i] = invertMove(moves[moves.length - 1 - i]);
  return out;
}

// ---------------------------------------------------------------- coordinates

function Cnk(n: number, k: number): number {
  if (n < k) return 0;
  if (k > n / 2) k = n - k;
  let s = 1;
  for (let i = n, j = 1; i !== n - k; i--, j++) {
    s *= i;
    s /= j;
  }
  return s;
}
function factorial(n: number): number {
  let r = 1;
  for (let i = 2; i <= n; i++) r *= i;
  return r;
}
function rotateLeft(a: number[], l: number, r: number): void {
  const t = a[l];
  for (let i = l; i < r; i++) a[i] = a[i + 1];
  a[r] = t;
}
function rotateRight(a: number[], l: number, r: number): void {
  const t = a[r];
  for (let i = r; i > l; i--) a[i] = a[i - 1];
  a[l] = t;
}

/** Permutation coordinate for the cubies start..end of the corners or edges. */
function permutationIndex(corners: boolean, start: number, end: number, fromEnd = false) {
  const maxOur = end - start;
  const maxB = factorial(maxOur + 1);
  const maxAll = corners ? 7 : 11;
  const name = corners ? 'cp' : 'ep';
  const our = new Array(maxOur + 1).fill(0);
  return {
    set(cube: Cube, index: number): Cube {
      for (let i = 0; i <= maxOur; i++) our[i] = i + start;
      let b = index % maxB;
      let a = (index / maxB) | 0;
      const perm = (cube as unknown as Record<string, number[]>)[name];
      for (let i = 0; i <= maxAll; i++) perm[i] = -1;
      for (let j = 1; j <= maxOur; j++) {
        let k = b % (j + 1);
        b = (b / (j + 1)) | 0;
        while (k > 0) {
          rotateRight(our, 0, j);
          k--;
        }
      }
      let x = maxOur;
      if (fromEnd) {
        for (let j = 0; j <= maxAll; j++) {
          const c = Cnk(maxAll - j, x + 1);
          if (a - c >= 0) {
            perm[j] = our[maxOur - x];
            a -= c;
            x--;
          }
        }
      } else {
        for (let j = maxAll; j >= 0; j--) {
          const c = Cnk(j, x + 1);
          if (a - c >= 0) {
            perm[j] = our[x];
            a -= c;
            x--;
          }
        }
      }
      return cube;
    },
    get(cube: Cube): number {
      const perm = (cube as unknown as Record<string, number[]>)[name];
      for (let i = 0; i <= maxOur; i++) our[i] = -1;
      let a = 0;
      let b = 0;
      let x = 0;
      if (fromEnd) {
        for (let j = maxAll; j >= 0; j--) {
          if (start <= perm[j] && perm[j] <= end) {
            a += Cnk(maxAll - j, x + 1);
            our[maxOur - x] = perm[j];
            x++;
          }
        }
      } else {
        for (let j = 0; j <= maxAll; j++) {
          if (start <= perm[j] && perm[j] <= end) {
            a += Cnk(j, x + 1);
            our[x] = perm[j];
            x++;
          }
        }
      }
      for (let j = maxOur; j >= 0; j--) {
        let k = 0;
        while (our[j] !== start + j) {
          rotateLeft(our, 0, j);
          k++;
        }
        b = (j + 1) * b + k;
      }
      return a * maxB + b;
    },
  };
}

const COORD = {
  twist: {
    set(cube: Cube, twist: number): Cube {
      let parity = 0;
      for (let i = 6; i >= 0; i--) {
        const ori = twist % 3;
        twist = (twist / 3) | 0;
        cube.co[i] = ori;
        parity += ori;
      }
      cube.co[7] = (3 - (parity % 3)) % 3;
      return cube;
    },
    get(cube: Cube): number {
      let v = 0;
      for (let i = 0; i <= 6; i++) v = 3 * v + cube.co[i];
      return v;
    },
  },
  flip: {
    set(cube: Cube, flip: number): Cube {
      let parity = 0;
      for (let i = 10; i >= 0; i--) {
        const ori = flip % 2;
        flip = (flip / 2) | 0;
        cube.eo[i] = ori;
        parity += ori;
      }
      cube.eo[11] = (2 - (parity % 2)) % 2;
      return cube;
    },
    get(cube: Cube): number {
      let v = 0;
      for (let i = 0; i <= 10; i++) v = 2 * v + cube.eo[i];
      return v;
    },
  },
  URFtoDLF: permutationIndex(true, 0, 5),
  URtoUL: permutationIndex(false, 0, 2),
  UBtoDF: permutationIndex(false, 3, 5),
  URtoDF: permutationIndex(false, 0, 5),
  FRtoBR: permutationIndex(false, 8, 11, true),
};

function cornerParity(cube: Cube): number {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (cube.cp[j] > cube.cp[i]) s++;
  return s % 2;
}

// ---------------------------------------------------------------- tables

const N_TWIST = 2187;
const N_FLIP = 2048;
const N_FRtoBR = 11880;
const N_SLICE1 = 495;
const N_SLICE2 = 24;
const N_URFtoDLF = 20160;
const N_URtoDF = 20160;
const N_URtoUL = 1320;
const N_UBtoDF = 1320;
const N_PARITY = 2;

const PARITY_MOVE = [
  [1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1],
  [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
];

/** Phase 2's moves: U, U2, U', R2, F2, D, D2, D', L2, B2. */
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;

/** Moves allowed after a move of face f (no face twice running, opposite faces only in U D, R L, F B order). */
const NEXT1: Int8Array[] = Array.from({ length: 7 }, (_, last) => {
  const out: number[] = [];
  for (let face = 0; face < 6; face++) if (last === 6 || (face !== last && face !== last - 3)) for (let p = 0; p < 3; p++) out.push(face * 3 + p);
  return Int8Array.from(out);
});
const NEXT2: Int8Array[] = Array.from({ length: 7 }, (_, last) => Int8Array.from(MOVES2.filter((m) => last === 6 || (((m / 3) | 0) !== last && ((m / 3) | 0) !== last - 3))));

const T: Record<string, Int32Array | Uint8Array> = {};

function moveTable(corners: boolean, coord: 'twist' | 'flip' | 'URFtoDLF' | 'URtoUL' | 'UBtoDF' | 'URtoDF' | 'FRtoBR', size: number): Int32Array {
  const table = new Int32Array(size * 18);
  const cube = new Cube();
  const apply = corners ? 'cornerMultiply' : 'edgeMultiply';
  for (let i = 0; i < size; i++) {
    (COORD[coord] as { set(c: Cube, v: number): Cube }).set(cube, i);
    for (let j = 0; j < 6; j++) {
      for (let k = 0; k < 3; k++) {
        (cube as unknown as Record<string, (m: unknown) => Cube>)[apply](BASIC[j]);
        table[i * 18 + j * 3 + k] = (COORD[coord] as { get(c: Cube): number }).get(cube);
      }
      (cube as unknown as Record<string, (m: unknown) => Cube>)[apply](BASIC[j]);
    }
  }
  return table;
}

function pruningTable(size: number, moves: number[], next: (i: number, m: number) => number): Uint8Array {
  const table = new Uint8Array(size).fill(255);
  table[0] = 0;
  let done = 1;
  for (let depth = 0; done < size; depth++) {
    for (let i = 0; i < size; i++) {
      if (table[i] !== depth) continue;
      for (const m of moves) {
        const j = next(i, m);
        if (table[j] === 255) {
          table[j] = depth + 1;
          done++;
        }
      }
    }
  }
  return table;
}

/** Builds every table once (about 2 seconds; the pruning BFS dominates). */
export function initTables(): void {
  if (T.ready) return;
  T.twist = moveTable(true, 'twist', N_TWIST);
  T.flip = moveTable(false, 'flip', N_FLIP);
  T.FRtoBR = moveTable(false, 'FRtoBR', N_FRtoBR);
  T.URFtoDLF = moveTable(true, 'URFtoDLF', N_URFtoDLF);
  T.URtoDF = moveTable(false, 'URtoDF', N_URtoDF);
  T.URtoUL = moveTable(false, 'URtoUL', N_URtoUL);
  T.UBtoDF = moveTable(false, 'UBtoDF', N_UBtoDF);
  T.merge = new Int32Array(336 * 336);
  const a = new Cube();
  const b = new Cube();
  for (let x = 0; x < 336; x++) {
    for (let y = 0; y < 336; y++) {
      COORD.URtoUL.set(a, x);
      COORD.UBtoDF.set(b, y);
      let v = 0;
      for (let i = 0; i < 8; i++) {
        if (a.ep[i] !== -1) {
          if (b.ep[i] !== -1) {
            v = -1;
            break;
          }
          b.ep[i] = a.ep[i];
        }
      }
      (T.merge as Int32Array)[x * 336 + y] = v === -1 ? -1 : COORD.URtoDF.get(b);
    }
  }
  const all = Array.from({ length: 18 }, (_, m) => m);
  T.sliceTwist = pruningTable(N_SLICE1 * N_TWIST, all, (i, m) => {
    const slice = i % N_SLICE1;
    const twist = (i / N_SLICE1) | 0;
    return (T.twist as Int32Array)[twist * 18 + m] * N_SLICE1 + (((T.FRtoBR as Int32Array)[slice * 24 * 18 + m] / 24) | 0);
  });
  T.sliceFlip = pruningTable(N_SLICE1 * N_FLIP, all, (i, m) => {
    const slice = i % N_SLICE1;
    const flip = (i / N_SLICE1) | 0;
    return (T.flip as Int32Array)[flip * 18 + m] * N_SLICE1 + (((T.FRtoBR as Int32Array)[slice * 24 * 18 + m] / 24) | 0);
  });
  T.sliceURFtoDLFParity = pruningTable(N_SLICE2 * N_URFtoDLF * N_PARITY, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE2;
    const c = ((i / 2 / N_SLICE2) | 0);
    return ((T.URFtoDLF as Int32Array)[c * 18 + m] * N_SLICE2 + (T.FRtoBR as Int32Array)[slice * 18 + m]) * 2 + PARITY_MOVE[parity][m];
  });
  T.sliceURtoDFParity = pruningTable(N_SLICE2 * N_URtoDF * N_PARITY, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE2;
    const c = ((i / 2 / N_SLICE2) | 0);
    return ((T.URtoDF as Int32Array)[c * 18 + m] * N_SLICE2 + (T.FRtoBR as Int32Array)[slice * 18 + m]) * 2 + PARITY_MOVE[parity][m];
  });
  T.ready = new Uint8Array([1]);
}

// ---------------------------------------------------------------- the search

export interface SolveStats {
  moves: number[] | null;
  nodes: number;
  probes: number;
}

/**
 * One two-phase search on one cube view: phase 1 by iterative deepening to the
 * subgroup <U, D, R2, F2, L2, B2>, then for each phase-1 solution phase 2.
 * Keeps searching after the first solution until at least probeMin further
 * phase-2 probes have run (or the node cap is hit, or the space is exhausted),
 * tracking the shortest solution found. Deterministic: node/probe counts only.
 */
export function solveOne(cube: Cube, opts: { maxLength: number; probeMin: number; nodeCap: number }): SolveStats {
  initTables();
  const twist = T.twist as Int32Array;
  const flip = T.flip as Int32Array;
  const FRtoBR = T.FRtoBR as Int32Array;
  const URFtoDLF = T.URFtoDLF as Int32Array;
  const URtoDF = T.URtoDF as Int32Array;
  const URtoUL = T.URtoUL as Int32Array;
  const UBtoDF = T.UBtoDF as Int32Array;
  const merge = T.merge as Int32Array;
  const sliceTwist = T.sliceTwist as Uint8Array;
  const sliceFlip = T.sliceFlip as Uint8Array;
  const sliceURFtoDLFParity = T.sliceURFtoDLFParity as Uint8Array;
  const sliceURtoDFParity = T.sliceURtoDFParity as Uint8Array;

  const flip0 = COORD.flip.get(cube);
  const twist0 = COORD.twist.get(cube);
  const frtobr0 = COORD.FRtoBR.get(cube);
  const slice0 = (frtobr0 / 24) | 0;
  const parity0 = cornerParity(cube);
  const urftodlf0 = COORD.URFtoDLF.get(cube);
  const urtoul0 = COORD.URtoUL.get(cube);
  const ubtodf0 = COORD.UBtoDF.get(cube);

  const path = new Int8Array(64);
  let best: number[] | null = null;
  let bestLen = opts.maxLength + 1;
  let spent = 0;
  let probes = 0;
  let probesSinceFirst = 0;
  let foundFirst = false;
  let stop = false;

  const dist1 = (fl: number, tw: number, sl: number): number =>
    Math.max(sliceFlip[N_SLICE1 * fl + sl], sliceTwist[N_SLICE1 * tw + sl]);
  const dist2 = (urtodf: number, urftodlf: number, frtobr: number, parity: number): number =>
    Math.max(sliceURtoDFParity[(N_SLICE2 * urtodf + frtobr) * 2 + parity], sliceURFtoDLFParity[(N_SLICE2 * urftodlf + frtobr) * 2 + parity]);

  function phase2(depth: number, togo: number, urtodf: number, urftodlf: number, frtobr: number, parity: number, last: number): boolean {
    if (++spent > opts.nodeCap) {
      stop = true;
      return false;
    }
    if (togo === 0) return dist2(urtodf, urftodlf, frtobr, parity) === 0;
    if (dist2(urtodf, urftodlf, frtobr, parity) > togo) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (phase2(depth + 1, togo - 1, URtoDF[urtodf * 18 + m], URFtoDLF[urftodlf * 18 + m], FRtoBR[frtobr * 18 + m], PARITY_MOVE[parity][m], (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }

  function startPhase2(d1: number): void {
    probes++;
    if (foundFirst) probesSinceFirst++;
    let urftodlf = urftodlf0;
    let frtobr = frtobr0;
    let parity = parity0;
    let urtoul = urtoul0;
    let ubtodf = ubtodf0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      urftodlf = URFtoDLF[urftodlf * 18 + m];
      frtobr = FRtoBR[frtobr * 18 + m];
      parity = PARITY_MOVE[parity][m];
      urtoul = URtoUL[urtoul * 18 + m];
      ubtodf = UBtoDF[ubtodf * 18 + m];
    }
    const urtodf = merge[urtoul * 336 + ubtodf];
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2(urtodf, urftodlf, frtobr, parity);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, urtodf, urftodlf, frtobr, parity, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        if (!foundFirst) {
          foundFirst = true;
          probesSinceFirst = 0;
          if (opts.probeMin <= 0) stop = true;
        }
        return;
      }
      if (stop) return;
    }
    if (foundFirst && probesSinceFirst >= opts.probeMin) stop = true;
  }

  function phase1(depth: number, togo: number, fl: number, tw: number, slice: number, last: number): void {
    if (++spent > opts.nodeCap) {
      stop = true;
      return;
    }
    if (togo === 0) {
      if (dist1(fl, tw, slice) === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) startPhase2(depth);
      return;
    }
    if (dist1(fl, tw, slice) > togo) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(depth + 1, togo - 1, flip[fl * 18 + m], twist[tw * 18 + m], (FRtoBR[slice * 24 * 18 + m] / 24) | 0, (m / 3) | 0);
      if (stop) return;
    }
  }

  for (let d1 = 0; d1 < bestLen && !stop; d1++) phase1(0, d1, flip0, twist0, slice0, 6);
  return { moves: best, nodes: spent, probes };
}

// ---------------------------------------------------------------- orientations

// Face normals and in-face down directions in (x, y, z), x -> R, y -> U, z -> F.
// A face's slots are read row by row as seen from outside, F at the bottom of
// U's picture and at the top of D's.
const FACE_NORMAL: number[][] = [
  [0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1],
];
const FACE_DOWN: number[][] = [
  [0, 0, 1], [0, -1, 0], [0, -1, 0], [0, 0, -1], [0, -1, 0], [0, -1, 0],
];
function cross(a: number[], b: number[]): number[] {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}
const FACE_RIGHT: number[][] = FACE_NORMAL.map((n, i) => cross(n, FACE_DOWN[i]));

/** 3D position of facelet slot p (face*9 + row*3 + col). The normal is doubled so the three stickers of one cubie get distinct positions. */
function slotPos(p: number): number[] {
  const face = (p / 9) | 0;
  const row = ((p % 9) / 3) | 0;
  const col = p % 3;
  const n = FACE_NORMAL[face];
  const r = FACE_RIGHT[face];
  const d = FACE_DOWN[face];
  return [2 * n[0] + r[0] * (col - 1) + d[0] * (row - 1), 2 * n[1] + r[1] * (col - 1) + d[1] * (row - 1), 2 * n[2] + r[2] * (col - 1) + d[2] * (row - 1)];
}

/** The slot whose 3D position is v, or -1 when v is no slot. */
function slotAt(v: number[]): number {
  for (let p = 0; p < 54; p++) {
    const q = slotPos(p);
    if (q[0] === v[0] && q[1] === v[1] && q[2] === v[2]) return p;
  }
  return -1;
}

interface Rotation {
  /** slot permutation: old slot p moves to new slot perm[p]. */
  perm: number[];
  /** face map: old face f is renamed to faceMap[f]. */
  faceMap: number[];
}

/** Rotations about the URF body diagonal: identity and +/-120 degrees. */
function makeRotation(axisPerm: (v: number[]) => number[]): Rotation {
  const perm = new Array(54);
  for (let p = 0; p < 54; p++) perm[p] = slotAt(axisPerm(slotPos(p)));
  const faceMap = new Array(6);
  for (let face = 0; face < 6; face++) {
    const n = axisPerm(FACE_NORMAL[face]);
    faceMap[face] = FACE_NORMAL.findIndex((m) => m[0] === n[0] && m[1] === n[1] && m[2] === n[2]);
  }
  return { perm, faceMap };
}
const ROTATIONS: Rotation[] = [
  makeRotation((v) => [v[0], v[1], v[2]]),
  makeRotation((v) => [v[1], v[2], v[0]]),
  makeRotation((v) => [v[2], v[0], v[1]]),
];

/**
 * Relabel a facelet string by a rotation: the sticker at old slot p moves to
 * slot perm[p] and its colour letter is renamed by faceMap. The result is a
 * valid facelet string for the same physical cube seen from a rotated frame.
 */
export function relabelFacelets(s: string, rot: Rotation): string {
  const out = new Array(54);
  for (let p = 0; p < 54; p++) out[rot.perm[p]] = FACES[rot.faceMap[FACES.indexOf(s[p])]];
  return out.join('');
}

export { ROTATIONS };

/** Map a move list back through a rotation: face f becomes the face that the rotation sends to f. */
function unmapMoves(moves: number[], rot: Rotation): number[] {
  const inv = new Array(6);
  for (let face = 0; face < 6; face++) inv[rot.faceMap[face]] = face;
  return moves.map((m) => inv[(m / 3) | 0] * 3 + (m % 3));
}

/** Merge adjacent moves on the same face (B B -> B2, B B' -> nothing). */
function simplifyMoves(moves: number[]): number[] {
  const out: number[] = [];
  for (const m of moves) {
    const last = out[out.length - 1];
    if (last !== undefined && ((last / 3) | 0) === ((m / 3) | 0)) {
      out.pop();
      const sum = ((last % 3) + 1 + ((m % 3) + 1)) % 4;
      if (sum === 1) out.push(((m / 3) | 0) * 3 + 0);
      else if (sum === 2) out.push(((m / 3) | 0) * 3 + 1);
      else if (sum === 3) out.push(((m / 3) | 0) * 3 + 2);
    } else {
      out.push(m);
    }
  }
  return out;
}

// ---------------------------------------------------------------- driver

/**
 * Solve a 54-letter facelet string (Kociemba order U R F D L B) with the
 * min2phase-style search: 6 orientation trials (3 UD axes x cube/inverse),
 * then single-move pre-move trials on the original cube. Returns a
 * space-separated HTM move string, or null when nothing of at most maxDepth
 * moves was found inside the node budgets. Deterministic.
 */
export function solveMin2Phase(
  facelets54: string,
  maxDepth: number,
  probeMin: number,
  nodeCapPerTrial = 2000000,
  preMoveCap = 500000,
  goodEnough = 17,
): string | null {
  const cube = Cube.fromFacelets(facelets54);
  if (cube === null) return null;
  initTables();
  let best: number[] | null = null;
  let bestLen = maxDepth + 1;
  const stopAt = Math.min(goodEnough, maxDepth - 3);

  for (const rot of ROTATIONS) {
    for (const inv of [false, true]) {
      if (best !== null && bestLen <= stopAt) break;
      const relabelled = Cube.fromFacelets(relabelFacelets(facelets54, rot));
      if (relabelled === null) continue;
      const trial = inv ? relabelled.inverse() : relabelled;
      const r = solveOne(trial, { maxLength: maxDepth, probeMin, nodeCap: nodeCapPerTrial });
      if (r.moves !== null) {
        let mapped = inv ? invertMoves(r.moves) : r.moves;
        mapped = simplifyMoves(unmapMoves(mapped, rot));
        if (mapped.length < bestLen) {
          best = mapped;
          bestLen = mapped.length;
        }
      }
    }
    if (best !== null && bestLen <= stopAt) break;
  }

  if (maxDepth >= 1) {
    for (let p = 0; p < 18; p++) {
      if (best !== null && bestLen <= stopAt) break;
      const moved = cube.clone().turn(p);
      const r = solveOne(moved, { maxLength: maxDepth - 1, probeMin, nodeCap: preMoveCap });
      if (r.moves !== null) {
        const cand = simplifyMoves([p, ...r.moves]);
        if (cand.length < bestLen) {
          best = cand;
          bestLen = cand.length;
        }
      }
    }
  }

  return best === null ? null : best.map(moveName).join(' ');
}

// ---------------------------------------------------------------- entry point
// make.fun rubiks-cube-solver-01: read /input/i001..i010/cube.txt, write
// /output/<id>/solution.txt. Deterministic: every search budget is a node
// count, never the wall clock; no randomness, no workers, no network.
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const moveCount = (s: string): number => (s === '' ? 0 : s.trim().split(/\s+/).length);
for (const id of readdirSync(I).sort()) {
  const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  let sol: string | null = solveMin2Phase(facelets, 20, 500);
  // Second pass: cubes stuck at 20 moves (or unsolved) get a bigger budget.
  if (sol === null || moveCount(sol) >= 20) {
    const retry = solveMin2Phase(facelets, 20, 500, 5000000, 1000000, 16);
    if (retry !== null && (sol === null || moveCount(retry) < moveCount(sol))) sol = retry;
  }
  // Last resort: allow 22 moves rather than leaving a cube unsolved.
  if (sol === null) sol = solveMin2Phase(facelets, 22, 5, 5000000, 1000000, 20) ?? '';
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), sol + '\n');
}
