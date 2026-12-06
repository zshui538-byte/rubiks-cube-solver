// Two-phase (Kociemba) Rubik's Cube solver, written from the algorithm's standard
// description. Phase 1 brings the cube into the subgroup <U, D, R2, F2, L2, B2>
// (all orientations zero, the four middle-slice edges in the slice), phase 2 solves
// it inside that subgroup. An improving loop then keeps searching for shorter
// solutions under a deterministic node budget (never the clock, so two runs of
// this program on the same input write byte-identical output).
//
// The cube definition (cubie order, the six basic turns, the facelet layout) is
// the contest spec's own, shared with its generator and checker. Everything
// else — coordinates, move tables, pruning tables, search — is built here at
// startup from those six turns; no table data is embedded.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------------------
// Cube model (cubies). Corners: URF UFL ULB UBR DFR DLF DBL DRB (0..7).
// Edges: UR UF UL UB DR DF DL DB FR FL BL BR (0..11). A state times a move m
// follows the spec: cp'[i] = cp[m.cp[i]], co'[i] = co[m.cp[i]] + m.co[i], and
// likewise for edges. Move number = face * 3 + power (0 quarter, 1 half,
// 2 counter-quarter); faces U R F D L B = 0..5.
// ---------------------------------------------------------------------------

interface CubieMove { cp: number[]; co: number[]; ep: number[]; eo: number[] }

// The six basic quarter turns, exactly as the contest's cube spec defines them.
const BASIC: CubieMove[] = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

/** The move "a then b" as a single cubie move. */
function compose(a: CubieMove, b: CubieMove): CubieMove {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = a.cp[b.cp[i]]; co[i] = (a.co[b.cp[i]] + b.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = a.ep[b.ep[i]]; eo[i] = (a.eo[b.ep[i]] + b.eo[i]) % 2; }
  return { cp, co, ep, eo };
}

const IDENTITY: CubieMove = {
  cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
  ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
};

/** All 18 moves: MOVES[face * 3 + power]. */
const MOVES: CubieMove[] = [];
for (let f = 0; f < 6; f++) {
  MOVES.push(BASIC[f]);
  MOVES.push(compose(BASIC[f], BASIC[f]));
  MOVES.push(compose(MOVES[f * 3 + 1], BASIC[f]));
}

/** Apply move m (a cubie move) to a cubie state, returning a fresh state. */
function applyMove(s: CubieMove, m: CubieMove): CubieMove {
  return compose(s, m);
}

// ---------------------------------------------------------------------------
// Facelet string -> cubie state (the spec's facelet layout).
// ---------------------------------------------------------------------------

const FACES = 'URFDLB';
const fc = (face: string, n: number) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [fc('U', 9), fc('R', 1), fc('F', 3)], [fc('U', 7), fc('F', 1), fc('L', 3)],
  [fc('U', 1), fc('L', 1), fc('B', 3)], [fc('U', 3), fc('B', 1), fc('R', 3)],
  [fc('D', 3), fc('F', 9), fc('R', 7)], [fc('D', 1), fc('L', 9), fc('F', 7)],
  [fc('D', 7), fc('B', 9), fc('L', 7)], [fc('D', 9), fc('R', 9), fc('B', 7)],
];
const EDGE_FACELET = [
  [fc('U', 6), fc('R', 2)], [fc('U', 8), fc('F', 2)], [fc('U', 4), fc('L', 2)], [fc('U', 2), fc('B', 2)],
  [fc('D', 6), fc('R', 8)], [fc('D', 2), fc('F', 8)], [fc('D', 4), fc('L', 8)], [fc('D', 8), fc('B', 8)],
  [fc('F', 6), fc('R', 4)], [fc('F', 4), fc('L', 6)], [fc('B', 6), fc('L', 4)], [fc('B', 4), fc('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function fromFacelets(s: string): CubieMove {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    const a = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const b = s[CORNER_FACELET[i][(ori + 2) % 3]];
    cp[i] = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === a && cc[2] === b);
    co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    ep[i] = j; eo[i] = o;
  }
  return { cp, co, ep, eo };
}

function isSolvedState(s: CubieMove): boolean {
  for (let i = 0; i < 8; i++) if (s.cp[i] !== i || s.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (s.ep[i] !== i || s.eo[i] !== 0) return false;
  return true;
}

// ---------------------------------------------------------------------------
// Coordinates.
//   twist  0..2186   corner orientation, base 3 over the first 7 corners
//   flip   0..2047   edge orientation, base 2 over the first 11 edges
//   slice  0..494    which 4 of the 12 edge positions hold the slice edges
//                    (FR FL BL BR), ranked by the combinatorial number system
//   cperm  0..40319  corner permutation (factorial number system)
//   eperm  0..40319  permutation of the 8 non-slice edges (phase 2 only)
//   sperm  0..23     permutation of the 4 slice edges within the slice
// ---------------------------------------------------------------------------

function twistOf(co: number[]): number {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + co[i];
  return t;
}
function coOfTwist(t: number, out: number[]): void {
  let sum = 0;
  for (let i = 6; i >= 0; i--) { out[i] = t % 3; sum += out[i]; t = (t / 3) | 0; }
  out[7] = (3 - (sum % 3)) % 3;
}
function flipOf(eo: number[]): number {
  let f = 0;
  for (let i = 0; i < 11; i++) f = f * 2 + eo[i];
  return f;
}
function eoOfFlip(f: number, out: number[]): void {
  let sum = 0;
  for (let i = 10; i >= 0; i--) { out[i] = f % 2; sum += out[i]; f = (f / 2) | 0; }
  out[11] = sum % 2;
}

const CNK: number[][] = [];
for (let n = 0; n <= 12; n++) {
  CNK.push(new Array(13).fill(0));
  CNK[n][0] = 1;
  for (let k = 1; k <= n; k++) CNK[n][k] = CNK[n - 1][k - 1] + CNK[n - 1][k];
}
function sliceOf(ep: number[]): number {
  // positions q0<q1<q2<q3 of the slice edges; rank = sum C(q_j, j+1)
  let rank = 0, j = 0;
  for (let p = 0; p < 12; p++) if (ep[p] >= 8) { rank += CNK[p][j + 1]; j++; }
  return rank;
}
function occOfSlice(rank: number, occ: boolean[]): void {
  // inverse of sliceOf: greedy from the largest chosen position down
  const q = [0, 0, 0, 0];
  let r = rank;
  for (let j = 3; j >= 0; j--) {
    let p = j === 3 ? 11 : q[j + 1] - 1;
    while (CNK[p][j + 1] > r) p--;
    q[j] = p;
    r -= CNK[p][j + 1];
  }
  occ.fill(false);
  for (let j = 0; j < 4; j++) occ[q[j]] = true;
}
const SLICE_GOAL = sliceOf(IDENTITY.ep); // slice edges home: positions 8..11

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
function permRank(a: number[], n: number): number {
  let r = 0;
  for (let i = 0; i < n - 1; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (a[j] < a[i]) c++;
    r += c * FACT[n - 1 - i];
  }
  return r;
}
function permUnrank(r: number, n: number, out: number[]): void {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const idx = (r / f) | 0;
    r -= idx * f;
    out[i] = avail.splice(idx, 1)[0];
  }
}

// ---------------------------------------------------------------------------
// Move tables, built once from the cubie moves.
// ---------------------------------------------------------------------------

const N_TWIST = 2187, N_FLIP = 2048, N_SLICE = 495, N_PERM = 40320, N_SPERM = 24;

const twistMove = new Uint16Array(N_TWIST * 18);
const flipMove = new Uint16Array(N_FLIP * 18);
const sliceMove = new Uint16Array(N_SLICE * 18);

// Phase 2 uses only these moves: U U2 U' D D2 D' R2 F2 L2 B2.
const P2: number[] = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16];
const P2_FACE: number[] = P2.map((m) => (m / 3) | 0);
const cpermMove = new Uint16Array(N_PERM * 10);
const epermMove = new Uint16Array(N_PERM * 10);
const spermMove = new Uint8Array(N_SPERM * 10);

function buildMoveTables(): void {
  const co = new Array(8), nc = new Array(8);
  for (let t = 0; t < N_TWIST; t++) {
    coOfTwist(t, co);
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      for (let i = 0; i < 8; i++) nc[i] = (co[mv.cp[i]] + mv.co[i]) % 3;
      twistMove[t * 18 + m] = twistOf(nc);
    }
  }
  const eo = new Array(12), ne = new Array(12);
  for (let f = 0; f < N_FLIP; f++) {
    eoOfFlip(f, eo);
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      for (let i = 0; i < 12; i++) ne[i] = (eo[mv.ep[i]] + mv.eo[i]) % 2;
      flipMove[f * 18 + m] = flipOf(ne);
    }
  }
  const occ = new Array(12).fill(false), nocc = new Array(12).fill(false);
  const epTmp = new Array(12);
  for (let s = 0; s < N_SLICE; s++) {
    occOfSlice(s, occ);
    for (let p = 0; p < 12; p++) epTmp[p] = occ[p] ? 8 : 0; // only slice membership matters
    for (let m = 0; m < 18; m++) {
      const mv = MOVES[m];
      for (let i = 0; i < 12; i++) nocc[i] = occ[mv.ep[i]];
      // encode nocc as a slice coordinate
      let rank = 0, j = 0;
      for (let p = 0; p < 12; p++) if (nocc[p]) { rank += CNK[p][j + 1]; j++; }
      sliceMove[s * 18 + m] = rank;
    }
  }
  const a = new Array(8), b = new Array(8);
  for (let p = 0; p < N_PERM; p++) {
    permUnrank(p, 8, a);
    for (let k = 0; k < 10; k++) {
      const mv = MOVES[P2[k]];
      for (let i = 0; i < 8; i++) b[i] = a[mv.cp[i]];
      cpermMove[p * 10 + k] = permRank(b, 8);
    }
  }
  for (let p = 0; p < N_PERM; p++) {
    permUnrank(p, 8, a);
    for (let k = 0; k < 10; k++) {
      const mv = MOVES[P2[k]];
      for (let i = 0; i < 8; i++) b[i] = a[mv.ep[i]];
      epermMove[p * 10 + k] = permRank(b, 8);
    }
  }
  const s4 = new Array(4), t4 = new Array(4);
  for (let p = 0; p < N_SPERM; p++) {
    permUnrank(p, 4, s4);
    for (let k = 0; k < 10; k++) {
      const mv = MOVES[P2[k]];
      for (let j = 0; j < 4; j++) t4[j] = s4[mv.ep[8 + j] - 8];
      spermMove[p * 10 + k] = permRank(t4, 4);
    }
  }
}

// ---------------------------------------------------------------------------
// Pruning tables: exact distances in coordinate projections, by BFS.
//   pruneTS[(slice, twist)]  phase 1 distance of (slice, twist) to (goal, 0)
//   pruneFS[(slice, flip)]   phase 1 distance of (slice, flip) to (goal, 0)
//   pruneCP[(cperm, sperm)]  phase 2 distance to (0, 0)
//   pruneEP[(eperm, sperm)]  phase 2 distance to (0, 0)
// ---------------------------------------------------------------------------

function bfsPrune(size: number, start: number[], step: (state: number, move: number) => number, moveCount: number): Int8Array {
  const dist = new Int8Array(size).fill(-1);
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  for (const s of start) { dist[s] = 0; queue[tail++] = s; }
  while (head < tail) {
    const cur = queue[head++];
    const d = dist[cur] + 1;
    for (let m = 0; m < moveCount; m++) {
      const ns = step(cur, m);
      if (dist[ns] < 0) { dist[ns] = d; queue[tail++] = ns; }
    }
  }
  return dist;
}

let pruneTS: Int8Array, pruneFS: Int8Array, pruneCP: Int8Array, pruneEP: Int8Array;

function buildPruningTables(): void {
  pruneTS = bfsPrune(N_SLICE * N_TWIST, [SLICE_GOAL * N_TWIST], (s, m) => {
    const sl = (s / N_TWIST) | 0, tw = s % N_TWIST;
    return sliceMove[sl * 18 + m] * N_TWIST + twistMove[tw * 18 + m];
  }, 18);
  pruneFS = bfsPrune(N_SLICE * N_FLIP, [SLICE_GOAL * N_FLIP], (s, m) => {
    const sl = (s / N_FLIP) | 0, fl = s % N_FLIP;
    return sliceMove[sl * 18 + m] * N_FLIP + flipMove[fl * 18 + m];
  }, 18);
  pruneCP = bfsPrune(N_PERM * N_SPERM, [0], (s, k) => {
    const cp = (s / N_SPERM) | 0, sp = s % N_SPERM;
    return cpermMove[cp * 10 + k] * N_SPERM + spermMove[sp * 10 + k];
  }, 10);
  pruneEP = bfsPrune(N_PERM * N_SPERM, [0], (s, k) => {
    const ep = (s / N_SPERM) | 0, sp = s % N_SPERM;
    return epermMove[ep * 10 + k] * N_SPERM + spermMove[sp * 10 + k];
  }, 10);
}

// ---------------------------------------------------------------------------
// Search. A shared deterministic budget counts expanded nodes across both
// phases; when it runs out the search unwinds and keeps the best found.
// ---------------------------------------------------------------------------

class Budget {
  left: number;
  constructor(n: number) { this.left = n; }
  /** Spend one node; false when the budget is exhausted. */
  spend(): boolean { return --this.left >= 0; }
}

const OPP = [3, 4, 5, 0, 1, 2]; // opposite face of each face

// Phase 1 DFS: enumerate every move sequence of exactly `depth` moves that
// lands in the subgroup; cb receives the move list and may return true to
// stop the enumeration early. Returns true when stopped early by cb.
function phase1Enum(
  twist: number, flip: number, slice: number, depth: number, prevFace: number,
  path: number[], budget: Budget, cb: (path: number[]) => boolean,
): boolean {
  if (depth === 0) {
    if (twist === 0 && flip === 0 && slice === SLICE_GOAL) return cb(path);
    return false;
  }
  if (!budget.spend()) return true; // unwind quietly on exhaustion
  const h = Math.max(pruneTS[slice * N_TWIST + twist], pruneFS[slice * N_FLIP + flip]);
  if (h > depth) return false;
  const d = path.length;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === prevFace) continue;
    if (face === OPP[prevFace] && face < prevFace) continue; // commuting pair, canonical order
    path.push(m);
    const stop = phase1Enum(
      twistMove[twist * 18 + m], flipMove[flip * 18 + m], sliceMove[slice * 18 + m],
      depth - 1, face, path, budget, cb,
    );
    path.pop();
    if (stop) return true;
  }
  return false;
}

// Phase 2 IDA*: a shortest solution of at most `limit` moves inside the
// subgroup, or null. budget bounds the work globally; cap bounds this one
// call, so a single unpromising phase-1 state cannot eat the cube's budget.
function phase2Solve(
  cperm: number, eperm: number, sperm: number, limit: number, budget: Budget, cap = 1_500_000,
): number[] | null {
  const path: number[] = [];
  let used = 0;
  const dfs = (cp: number, ep: number, sp: number, depth: number, prevFace: number): boolean => {
    if (depth === 0) return cp === 0 && ep === 0 && sp === 0;
    if (++used > cap || !budget.spend()) return false;
    const h = Math.max(pruneCP[cp * N_SPERM + sp], pruneEP[ep * N_SPERM + sp]);
    if (h > depth) return false;
    for (let k = 0; k < 10; k++) {
      const face = P2_FACE[k];
      if (face === prevFace) continue;
      if (face === OPP[prevFace] && face < prevFace) continue;
      path.push(P2[k]);
      if (dfs(cpermMove[cp * 10 + k], epermMove[ep * 10 + k], spermMove[sp * 10 + k], depth - 1, face)) return true;
      path.pop();
    }
    return false;
  };
  for (let d = Math.max(pruneCP[cperm * N_SPERM + sperm], pruneEP[eperm * N_SPERM + sperm]); d <= limit; d++) {
    if (dfs(cperm, eperm, sperm, d, -1)) return path.slice();
    if (budget.left < 0) return null;
  }
  return null;
}

/** Phase-2 coordinates of a cubie state that lies in the subgroup. */
function phase2Coords(s: CubieMove): [number, number, number] {
  const cp = permRank(s.cp, 8);
  const ep = permRank(s.ep.slice(0, 8), 8);
  const sp = permRank([s.ep[8] - 8, s.ep[9] - 8, s.ep[10] - 8, s.ep[11] - 8], 4);
  return [cp, ep, sp];
}

/** Merge adjacent turns of one face; returns the reduced move list. */
function merged(moves: number[]): number[] {
  const faces: number[] = [], powers: number[] = []; // power in quarter turns, 1..3
  for (const m of moves) {
    const face = (m / 3) | 0, power = (m % 3) + 1;
    if (faces.length > 0 && faces[faces.length - 1] === face) {
      const sum = (powers[powers.length - 1] + power) % 4;
      if (sum === 0) { faces.pop(); powers.pop(); }
      else powers[powers.length - 1] = sum;
    } else { faces.push(face); powers.push(power); }
  }
  return faces.map((f, i) => f * 3 + (powers[i] - 1));
}

const MOVE_NAME = (m: number) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

/** Solve one cube; returns the move list. budget is spent as search proceeds. */
function solveCube(start: CubieMove, budget: Budget): number[] {
  if (isSolvedState(start)) return [];
  const twist = twistOf(start.co), flip = flipOf(start.eo), slice = sliceOf(start.ep);
  let best: number[] | null = null;
  let bestLen = Infinity;

  // Try phase-1 sequences of length d1; for each, solve phase 2 within the
  // remaining allowance. First pass aims at any solution of <= 22 moves (the
  // allowance cubejs-style solvers use); the improving passes then lower the
  // target one move at a time while budget remains.
  const tryDepth = (d1: number, allowance: number, stopFirst = false): boolean => {
    // returns true when enumeration was cut short by the budget
    return phase1Enum(twist, flip, slice, d1, -1, [], budget, (p1) => {
      let st = start;
      for (const m of p1) st = applyMove(st, MOVES[m]);
      const [cp, ep, sp] = phase2Coords(st);
      const h2 = Math.max(pruneCP[cp * N_SPERM + sp], pruneEP[ep * N_SPERM + sp]);
      if (d1 + h2 > Math.min(allowance, bestLen)) return false; // cannot reach the target
      const p2 = phase2Solve(cp, ep, sp, Math.min(allowance - d1, bestLen - d1), budget);
      if (p2 !== null) {
        const full = merged([...p1, ...p2]);
        if (full.length < bestLen) { best = full; bestLen = full.length; }
      }
      return budget.left < 0 || (stopFirst && best !== null);
    });
  };

  const lb1 = Math.max(pruneTS[slice * N_TWIST + twist], pruneFS[slice * N_FLIP + flip]);
  // First solution: phase-1 depth ascending, total allowance 22.
  for (let d1 = lb1; d1 <= 14 && best === null; d1++) {
    if (tryDepth(d1, 22, true)) break;
  }
  if (best === null) {
    // Fallback with a wider allowance (should not happen for real cubes).
    for (let d1 = lb1; d1 <= 16 && best === null; d1++) {
      if (tryDepth(d1, 30, true)) break;
    }
  }
  // Improvement: re-enumerate with the target set by the incumbent.
  while (best !== null && budget.left > 0) {
    const before = bestLen;
    let cut = false;
    for (let d1 = lb1; d1 <= bestLen - 1 && !cut; d1++) {
      cut = tryDepth(d1, bestLen - 1);
    }
    if (bestLen === before) break; // a full pass found nothing shorter
  }
  return best ?? [];
}

// ---------------------------------------------------------------------------
// Whole-cube rotations. The two-phase search is tied to the U/D axis; running
// it on a conjugate R^-1 C R of the cube, where R cycles the axes, makes
// another axis play that role, finds different solutions, and the shortest
// of the three views wins. A solution of the conjugate maps back move by
// move through the same conjugation: the face whose normal is the
// inverse-rotated normal, with the same power (rotations preserve
// handedness). The rotation itself is a signed permutation matrix acting on
// (position, normal) coordinates of the 54 facelets, built from the net's
// geometry below.
// ---------------------------------------------------------------------------

type Vec = [number, number, number];
const FACE_NORMAL: Vec[] = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];

/** (position, normal) of every facelet, from the net in the cube spec. */
function faceletGeometry(): { pos: Vec; nrm: Vec }[] {
  const out: { pos: Vec; nrm: Vec }[] = new Array(54);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    out[0 * 9 + r * 3 + c] = { pos: [c - 1, 1, r - 1], nrm: FACE_NORMAL[0] };  // U: row 0 at B
    out[1 * 9 + r * 3 + c] = { pos: [1, 1 - r, 1 - c], nrm: FACE_NORMAL[1] };  // R: col 0 at F
    out[2 * 9 + r * 3 + c] = { pos: [c - 1, 1 - r, 1], nrm: FACE_NORMAL[2] };  // F
    out[3 * 9 + r * 3 + c] = { pos: [c - 1, -1, 1 - r], nrm: FACE_NORMAL[3] };  // D: row 0 at F
    out[4 * 9 + r * 3 + c] = { pos: [-1, 1 - r, c - 1], nrm: FACE_NORMAL[4] };  // L: col 0 at B
    out[5 * 9 + r * 3 + c] = { pos: [1 - c, 1 - r, -1], nrm: FACE_NORMAL[5] };  // B: col 0 at R
  }
  return out;
}

type Mat = [Vec, Vec, Vec]; // rows; v' = M v
const applyMat = (M: Mat, v: Vec): Vec => [
  M[0][0] * v[0] + M[0][1] * v[1] + M[0][2] * v[2],
  M[1][0] * v[0] + M[1][1] * v[1] + M[1][2] * v[2],
  M[2][0] * v[0] + M[2][1] * v[1] + M[2][2] * v[2],
];
const transpose = (M: Mat): Mat => [
  [M[0][0], M[1][0], M[2][0]], [M[0][1], M[1][1], M[2][1]], [M[0][2], M[1][2], M[2][2]],
];

/** The three views: identity, and the two 120-degree rotations about the
 *  (1,1,1) diagonal that cycle the axes, sending U to R and U to F. */
const VIEWS: Mat[] = [
  [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
  [[0, 0, 1], [1, 0, 0], [0, 1, 0]],
  [[0, 1, 0], [0, 0, 1], [1, 0, 0]],
];

interface View {
  /** dest facelet index for each source facelet under the rotation */
  dest: number[];
  /** face index a move's face maps back to, per rotated-frame face */
  backFace: number[];
  /** inverse of the rotation itself as a cubie state */
  rInv: CubieMove;
}

const SOLVED_FACELETS = 'UUUUUUUUURRRRRRRRRFFFFFFFFFDDDDDDDDDLLLLLLLLLBBBBBBBBB';

/** The inverse of a cubie state (as a group element). */
function cubieInverse(s: CubieMove): CubieMove {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[s.cp[i]] = i; co[s.cp[i]] = (3 - s.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[s.ep[i]] = i; eo[s.ep[i]] = (2 - s.eo[i]) % 2; }
  return { cp, co, ep, eo };
}

function rotateFacelets(s: string, dest: number[]): string {
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[dest[i]] = s[i];
  return out.join('');
}

function buildViews(): View[] {
  const geo = faceletGeometry();
  const key = (p: Vec, n: Vec) => p.join(',') + '|' + n.join(',');
  const index = new Map<string, number>();
  geo.forEach((g, i) => index.set(key(g.pos, g.nrm), i));
  return VIEWS.map((M) => {
    const dest = new Array(54);
    for (let i = 0; i < 54; i++) {
      dest[i] = index.get(key(applyMat(M, geo[i].pos), applyMat(M, geo[i].nrm)))!;
    }
    const inv = transpose(M);
    const backFace = FACE_NORMAL.map((n) => {
      const m = applyMat(inv, n);
      return FACE_NORMAL.findIndex((x) => x[0] === m[0] && x[1] === m[1] && x[2] === m[2]);
    });
    // Rotating a facelet string permutes its slots, which acts on the state
    // as right-multiplication by the rotation R (the state the rotated solved
    // string names). The conjugate R^-1 C R is what shares C's solutions.
    const r = fromFacelets(rotateFacelets(SOLVED_FACELETS, dest));
    return { dest, backFace, rInv: cubieInverse(r) };
  });
}

// ---------------------------------------------------------------------------
// Entry point.
// ---------------------------------------------------------------------------

buildMoveTables();
buildPruningTables();
const VIEWS_BUILT = buildViews();

const INPUT = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

// Deterministic work budget: node expansions, dealt out per cube and
// view so the whole run stays well inside the wall. Nothing here reads
// the clock, so repeated runs produce identical output.
const BUDGET_PER_VIEW = 20_000_000;

const ids = readdirSync(INPUT).sort();
for (const id of ids) {
  const facelets = readFileSync(join(INPUT, id, 'cube.txt'), 'utf8').trim();
  const cube = fromFacelets(facelets);
  const solvesOriginal = (moves: number[]): boolean => {
    let st = cube;
    for (const m of moves) st = applyMove(st, MOVES[m]);
    return isSolvedState(st);
  };
  let best: number[] | null = null;
  for (const view of VIEWS_BUILT) {
    if (best !== null && best.length <= 15) break; // cannot realistically improve
    // The conjugate R^-1 C R: same cube, seen with another axis as U/D.
    const rotated = compose(view.rInv, fromFacelets(rotateFacelets(facelets, view.dest)));
    const sol = solveCube(rotated, new Budget(BUDGET_PER_VIEW));
    if (sol.length === 0 && !isSolvedState(rotated)) continue;
    const mapped = merged(sol.map((m) => view.backFace[(m / 3) | 0] * 3 + (m % 3)));
    // Only a candidate verified against the original cube may compete.
    if ((best === null || mapped.length < best.length) && solvesOriginal(mapped)) best = mapped;
  }
  const answer = best ?? [];
  mkdirSync(join(OUTPUT, id), { recursive: true });
  writeFileSync(join(OUTPUT, id, 'solution.txt'), answer.map(MOVE_NAME).join(' ') + '\n');
}
