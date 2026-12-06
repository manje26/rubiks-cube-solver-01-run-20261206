// Trident — a Rubik's Cube solver for make.fun's rubiks-cube-solver-01-run-20261206.
// One program answers 10 scrambled 3x3 cubes (Kociemba facelet strings) with short
// move strings in the half-turn metric. It is a two-phase solver (Kociemba's algorithm):
// phase 1 reaches the subgroup <U, D, R2, F2, L2, B2> (oriented corners and edges, slice
// edges home), phase 2 solves inside it. It searches every axis of the cube (U/D, R/L,
// F/B as the phase-1 axis) and keeps the shortest solution it finds inside a fixed,
// deterministic node budget — the budget is counted in search nodes, never in wall time,
// so two runs write identical bytes. Everything is derived here from 3D geometry: the
// face turns are layer rotations, the cubie move tables are read off those rotations,
// and the pruning tables are built by breadth-first search at startup.
//
// Determinism: no clock, no randomness, no environment reads beyond the two directory
// variables the harness documents (MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR). All tables
// are rebuilt from scratch on every run, so the search sees the same numbers each time.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ------------------------------------------------------------------ small math

const Cnk = (n, k) => {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let s = 1;
  for (let i = n, j = 1; i > n - k; i--, j++) { s = (s * i) / j; }
  return s;
};
const fact = (n) => { let r = 1; for (let i = 2; i <= n; i++) r *= i; return r; };

// ------------------------------------------------------------------ the cube in 3D
// Axes: x is R+, y is U+, z is F+. A corner cubie is named by its three faces
// (URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB); an edge by its two (UR, UF, ...).
// A facelet is one sticker: it has a cubie position and an outward normal.

const FACES = 'URFDLB';
const CPOS = [[1, 1, 1], [-1, 1, 1], [-1, 1, -1], [1, 1, -1], [1, -1, 1], [-1, -1, 1], [-1, -1, -1], [1, -1, -1]];
const EPOS = [[1, 1, 0], [0, 1, 1], [-1, 1, 0], [0, 1, -1], [1, -1, 0], [0, -1, 1], [-1, -1, 0], [0, -1, -1], [1, 0, 1], [-1, 0, 1], [-1, 0, -1], [1, 0, -1]];
const FN = { U: [0, 1, 0], R: [1, 0, 0], F: [0, 0, 1], D: [0, -1, 0], L: [-1, 0, 0], B: [0, 0, -1] };
const CC = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EC = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];
const fi = (face, n) => 9 * FACES.indexOf(face) + n - 1;
// The three facelets of each corner, in the order of its colour triple; the two of each edge.
const CF = [
  [fi('U', 9), fi('R', 1), fi('F', 3)], [fi('U', 7), fi('F', 1), fi('L', 3)],
  [fi('U', 1), fi('L', 1), fi('B', 3)], [fi('U', 3), fi('B', 1), fi('R', 3)],
  [fi('D', 3), fi('F', 9), fi('R', 7)], [fi('D', 1), fi('L', 9), fi('F', 7)],
  [fi('D', 7), fi('B', 9), fi('L', 7)], [fi('D', 9), fi('R', 9), fi('B', 7)],
];
const EF = [
  [fi('U', 6), fi('R', 2)], [fi('U', 8), fi('F', 2)], [fi('U', 4), fi('L', 2)], [fi('U', 2), fi('B', 2)],
  [fi('D', 6), fi('R', 8)], [fi('D', 2), fi('F', 8)], [fi('D', 4), fi('L', 8)], [fi('D', 8), fi('B', 8)],
  [fi('F', 6), fi('R', 4)], [fi('F', 4), fi('L', 6)], [fi('B', 6), fi('L', 4)], [fi('B', 4), fi('R', 6)],
];

// Every facelet's cubie position and outward normal, and the reverse lookup.
const FP = new Array(54);
const FN2 = new Array(54);
for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) { FP[CF[i][n]] = CPOS[i]; FN2[CF[i][n]] = FN[CC[i][n]]; }
for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) { FP[EF[i][n]] = EPOS[i]; FN2[EF[i][n]] = FN[EC[i][n]]; }
for (let i = 0; i < 6; i++) { FP[9 * i + 4] = FN[FACES[i]]; FN2[9 * i + 4] = FN[FACES[i]]; }
const pkey = (p, n) => p[0] + ',' + p[1] + ',' + p[2] + '|' + n[0] + ',' + n[1] + ',' + n[2];
const LOOKUP = new Map();
for (let i = 0; i < 54; i++) LOOKUP.set(pkey(FP[i], FN2[i]), i);

// A +90 degree rotation about one axis (right-hand rule) and its inverse.
const rotX = (d) => (d > 0 ? ([x, y, z]) => [x, -z, y] : ([x, y, z]) => [x, z, -y]);
const rotY = (d) => (d > 0 ? ([x, y, z]) => [z, y, -x] : ([x, y, z]) => [-z, y, x]);
const rotZ = (d) => (d > 0 ? ([x, y, z]) => [-y, x, z] : ([x, y, z]) => [y, -x, z]);
// A face turn is clockwise as seen looking at the face: a -90 degree rotation
// about its outward normal. The layer is the facelets sitting on that face.
const TURN = [
  { rot: rotY(-1), axis: 1, at: 1 },   // U
  { rot: rotX(-1), axis: 0, at: 1 },   // R
  { rot: rotZ(-1), axis: 2, at: 1 },   // F
  { rot: rotY(1), axis: 1, at: -1 },   // D
  { rot: rotX(1), axis: 0, at: -1 },   // L
  { rot: rotZ(1), axis: 2, at: -1 },   // B
];
// FACE_PERM[f][i] = where facelet i goes under a quarter turn of face f.
const FACE_PERM = TURN.map((t) => {
  const perm = new Array(54);
  for (let i = 0; i < 54; i++) {
    if (FP[i][t.axis] !== t.at) { perm[i] = i; continue; }
    perm[i] = LOOKUP.get(pkey(t.rot(FP[i]), t.rot(FN2[i])));
  }
  return perm;
});

// ------------------------------------------------------------------ cubie state
// A cube is four arrays: cp/co (8 corners), ep/eo (12 edges). Orientation is the
// twist of the U/D colour: for a corner, which of its three facelets (in CF order,
// facelet 0 is the U/D one) holds the U or D colour; for an edge, 0 when its two
// colours sit in EC order, 1 when flipped.

function cubeFromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Int8Array(8), co = new Int8Array(8), ep = new Int8Array(12), eo = new Int8Array(12);
  const seenC = new Set(), seenE = new Set();
  for (let i = 0; i < 8; i++) {
    const a = s[CF[i][0]], b = s[CF[i][1]], c = s[CF[i][2]];
    let ori = a === 'U' || a === 'D' ? 0 : b === 'U' || b === 'D' ? 1 : 2;
    if (ori === 2 && c !== 'U' && c !== 'D') return null;
    const j = CC.findIndex((cc) => cc[0] === (ori === 0 ? a : ori === 1 ? b : c) && cc[1] === (ori === 0 ? b : ori === 1 ? c : a) && cc[2] === (ori === 0 ? c : ori === 1 ? a : b));
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j); cp[i] = j; co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EF[i][0]], b = s[EF[i][1]];
    let j = EC.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EC.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j); ep[i] = j; eo[i] = o;
  }
  return { cp, co, ep, eo };
}

function faceletsOf(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CF[i][(n + c.co[i]) % 3]] = CC[c.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EF[i][(n + c.eo[i]) % 2]] = EC[c.ep[i]][n];
  return out.join('');
}

const solvedState = () => ({
  cp: Int8Array.from([0, 1, 2, 3, 4, 5, 6, 7]),
  co: new Int8Array(8),
  ep: Int8Array.from([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]),
  eo: new Int8Array(12),
});

// The cubie move tables, read off the facelet rotations: turn the solved cube's
// facelets by face f and see where every cubie lands and how it twists.
// MCP[f][k] = the position the corner at position k moves to; MCOD[f][k] its twist.
const MCP = [], MCOD = [], MEP = [], MEOD = [];
for (let f = 0; f < 6; f++) {
  const s = faceletsOf(solvedState());
  const moved = new Array(54);
  for (let i = 0; i < 54; i++) moved[FACE_PERM[f][i]] = s[i];
  const c = cubeFromFacelets(moved.join(''));
  const cp = new Int8Array(8), co = new Int8Array(8), ep = new Int8Array(12), eo = new Int8Array(12);
  for (let i = 0; i < 8; i++) { cp[c.cp[i]] = i; co[c.cp[i]] = c.co[i]; }
  for (let i = 0; i < 12; i++) { ep[c.ep[i]] = i; eo[c.ep[i]] = c.eo[i]; }
  MCP.push(cp); MCOD.push(co); MEP.push(ep); MEOD.push(eo);
}
// The 18 moves (face x 3 + power) as flat tables, composed from the quarter turns.
// MCP18[m*8+i] is the position the cubie starting at position i ends up at after
// move m, and MCOD18[m*8+i] the twist it gains on the way: compose by following
// each starting position through the quarter turns, not by turning a state.
const N18 = 18;
const MCP18 = new Int8Array(N18 * 8), MCOD18 = new Int8Array(N18 * 8);
const MEP18 = new Int8Array(N18 * 12), MEOD18 = new Int8Array(N18 * 12);
for (let f = 0; f < 6; f++) {
  // power 0: one quarter turn; power 1: two; power 2: three.
  let cp = [0, 1, 2, 3, 4, 5, 6, 7], co = [0, 0, 0, 0, 0, 0, 0, 0];
  let ep = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo = new Array(12).fill(0);
  for (let p = 0; p < 3; p++) {
    const ncp = new Array(8), nco = new Array(8), nep = new Array(12), neo = new Array(12);
    for (let i = 0; i < 8; i++) { ncp[i] = MCP[f][cp[i]]; nco[i] = (co[i] + MCOD[f][cp[i]]) % 3; }
    for (let i = 0; i < 12; i++) { nep[i] = MEP[f][ep[i]]; neo[i] = (eo[i] + MEOD[f][ep[i]]) % 2; }
    cp = ncp; co = nco; ep = nep; eo = neo;
    const m = f * 3 + p;
    for (let i = 0; i < 8; i++) { MCP18[m * 8 + i] = cp[i]; MCOD18[m * 8 + i] = co[i]; }
    for (let i = 0; i < 12; i++) { MEP18[m * 12 + i] = ep[i]; MEOD18[m * 12 + i] = eo[i]; }
  }
}

// Apply move m to a cubie state, writing the result into dst (whose arrays are
// reused, so table building allocates nothing in its inner loop).
function applyMoveInto(src, m, dst) {
  const cp = dst.cp, co = dst.co, ep = dst.ep, eo = dst.eo;
  for (let i = 0; i < 8; i++) { cp[MCP18[m * 8 + i]] = src.cp[i]; co[MCP18[m * 8 + i]] = (src.co[i] + MCOD18[m * 8 + i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[MEP18[m * 12 + i]] = src.ep[i]; eo[MEP18[m * 12 + i]] = (src.eo[i] + MEOD18[m * 12 + i]) % 2; }
  return dst;
}
const _applyTmp = solvedState();
function applyMove(c, m) {
  applyMoveInto(c, m, _applyTmp);
  c.cp.set(_applyTmp.cp); c.co.set(_applyTmp.co); c.ep.set(_applyTmp.ep); c.eo.set(_applyTmp.eo);
  return c;
}

// ------------------------------------------------------------------ coordinates
// A coordinate is one number for a slice of the cube's state:
//   twist 0..2186: corner orientations (base 3, first seven corners)
//   flip  0..2047: edge orientations (base 2, first eleven edges)
//   FRtoBR 0..11879: the four slice edges (FR, FL, BL, BR): which four slots hold
//     them (a combination index, 0..494) times 24 plus their order (a factoradic)
//   URFtoDLF 0..20159: corners URF..DLF: which six of the eight corner slots hold
//     them times 720 plus their order
//   URtoDF 0..20159: edges UR..DF among the eight non-slice slots (phase 2 only)
//   URtoUL / UBtoDF 0..1319: edges UR..UL / UB..DF among all twelve slots
// The combination part uses the lexicographic ranking: for subset positions
// p0 < p1 < ... (0-based), rank = C(p0,1) + C(p1,2) + ... . The order part is the
// factoradic (Lehmer) rank of the pieces in position order.

function permGet(arr, lo, hi, n) {
  const k = hi - lo + 1;
  let a = 0, b = 0, seen = 0, mask = (1 << k) - 1;
  for (let j = 0; j < n; j++) {
    const v = arr[j];
    if (v < lo || v > hi) continue;
    a += Cnk(j, seen + 1);
    const bit = v - lo;
    let r = 0;
    for (let q = 0; q < bit; q++) if (mask & (1 << q)) r++;
    b = b * (k - seen) + r;
    mask &= ~(1 << bit);
    seen++;
  }
  return a * fact(k) + b;
}

function permSet(arr, lo, hi, n, idx) {
  const k = hi - lo + 1, fk = fact(k);
  let a = Math.floor(idx / fk), b = idx % fk;
  const pos = new Array(k);
  for (let i = k - 1; i >= 0; i--) {
    let c = i;
    while (c + 1 < n && Cnk(c + 1, i + 1) <= a) c++;
    pos[i] = c;
    a -= Cnk(c, i + 1);
  }
  // Factoradic unranking over a bitmask of the values still to place.
  let mask = (1 << k) - 1;
  const seq = new Array(k);
  for (let i = 0; i < k; i++) {
    const f = fact(k - 1 - i);
    const r = Math.floor(b / f);
    b %= f;
    let v = -1, cnt = -1;
    for (let q = 0; q < k; q++) if (mask & (1 << q)) { cnt++; if (cnt === r) { v = q; break; } }
    seq[i] = lo + v;
    mask &= ~(1 << v);
  }
  for (let j = 0; j < n; j++) arr[j] = -1;
  for (let i = 0; i < k; i++) arr[pos[i]] = seq[i];
  // The pieces outside the subset are left as -1: a coordinate only constrains
  // its own pieces, and callers that need a full state fill the rest themselves.
  return arr;
}

// URtoDF lives on the eight non-slice slots only (phase 2): same ranking, but the
// combination runs over slots 0..7 and the fillers are DL, DB and the slice edges.
function urtodfGet(ep) {
  const k = 6;
  let a = 0, b = 0, seen = 0, mask = 63;
  for (let j = 0; j < 8; j++) {
    const v = ep[j];
    if (v < 0 || v > 5) continue;
    a += Cnk(j, seen + 1);
    let r = 0;
    for (let q = 0; q < v; q++) if (mask & (1 << q)) r++;
    b = b * (k - seen) + r;
    mask &= ~(1 << v);
    seen++;
  }
  return a * 720 + b;
}
function urtodfSet(ep, idx) {
  const k = 6;
  let a = Math.floor(idx / 720), b = idx % 720;
  const pos = new Array(k);
  for (let i = k - 1; i >= 0; i--) {
    let c = i;
    while (c + 1 < 8 && Cnk(c + 1, i + 1) <= a) c++;
    pos[i] = c;
    a -= Cnk(c, i + 1);
  }
  let mask = 63;
  const seq = new Array(k);
  for (let i = 0; i < k; i++) {
    const f = fact(k - 1 - i);
    const r = Math.floor(b / f);
    b %= f;
    let v = -1, cnt = -1;
    for (let q = 0; q < k; q++) if (mask & (1 << q)) { cnt++; if (cnt === r) { v = q; break; } }
    seq[i] = v;
    mask &= ~(1 << v);
  }
  for (let j = 0; j < 12; j++) ep[j] = -1;
  for (let i = 0; i < k; i++) ep[pos[i]] = seq[i];
  const comp = [6, 7, 8, 9, 10, 11];
  let ci = 0;
  for (let j = 0; j < 12; j++) if (ep[j] === -1) ep[j] = comp[ci++];
  return ep;
}

const twistGet = (co) => { let v = 0; for (let i = 0; i < 7; i++) v = 3 * v + co[i]; return v; };
const twistSet = (co, t) => {
  let p = 0;
  for (let i = 6; i >= 0; i--) { co[i] = t % 3; t = Math.floor(t / 3); p += co[i]; }
  co[7] = (3 - (p % 3)) % 3;
  return co;
};
const flipGet = (eo) => { let v = 0; for (let i = 0; i < 11; i++) v = 2 * v + eo[i]; return v; };
const flipSet = (eo, f) => {
  let p = 0;
  for (let i = 10; i >= 0; i--) { eo[i] = f % 2; f = Math.floor(f / 2); p += eo[i]; }
  eo[11] = (2 - (p % 2)) % 2;
  return eo;
};
const cornerParity = (cp) => {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (cp[j] > cp[i]) s++;
  return s % 2;
};

// One scratch cube per coordinate, reused while its move table is built.
// The move is applied into a second reused state, so the inner loop allocates
// nothing: the table build is pure table lookups and small integer arithmetic.
function buildMoveTable(kind, size, moves) {
  const table = new Int32Array(size * 18).fill(-1);
  const c = solvedState(), d = solvedState();
  for (let i = 0; i < size; i++) {
    if (kind === 'twist') twistSet(c.co, i);
    else if (kind === 'flip') flipSet(c.eo, i);
    else if (kind === 'frtobr') permSet(c.ep, 8, 11, 12, i);
    else if (kind === 'urftodlf') permSet(c.cp, 0, 5, 8, i);
    else if (kind === 'urtodf') urtodfSet(c.ep, i);
    else if (kind === 'urtoul') permSet(c.ep, 0, 2, 12, i);
    else if (kind === 'ubtodf') permSet(c.ep, 3, 5, 12, i);
    // Reset the parts the coordinate does not own, so the state stays canonical.
    if (kind !== 'twist') c.co.fill(0);
    if (kind !== 'flip') c.eo.fill(0);
    if (kind === 'twist' || kind === 'flip') { c.cp.set([0, 1, 2, 3, 4, 5, 6, 7]); c.ep.set([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]); }
    for (const m of moves) {
      applyMoveInto(c, m, d);
      let v;
      if (kind === 'twist') v = twistGet(d.co);
      else if (kind === 'flip') v = flipGet(d.eo);
      else if (kind === 'frtobr') v = permGet(d.ep, 8, 11, 12);
      else if (kind === 'urftodlf') v = permGet(d.cp, 0, 5, 8);
      else if (kind === 'urtodf') v = urtodfGet(d.ep);
      else if (kind === 'urtoul') v = permGet(d.ep, 0, 2, 12);
      else v = permGet(d.ep, 3, 5, 12);
      table[i * 18 + m] = v;
    }
  }
  return table;
}

// ------------------------------------------------------------------ tables
// Phase 2's moves: U, U2, U', R2, F2, D, D2, D', L2, B2.
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const ALL18 = Array.from({ length: 18 }, (_, m) => m);
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;
const PARITY_MOVE = [
  [1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1],
  [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
];
// After a move of face f, which faces may follow (no face twice running, opposite
// faces only in the order U D, R L, F B — the generator's own scramble rule).
const NEXT1 = Array.from({ length: 7 }, (_, last) => {
  const out = [];
  for (let f = 0; f < 6; f++) if (last === 6 || (f !== last && f !== last - 3)) for (let p = 0; p < 3; p++) out.push(f * 3 + p);
  return out;
});
const NEXT2 = Array.from({ length: 7 }, (_, last) => MOVES2.filter((m) => last === 6 || (((m / 3) | 0) !== last && ((m / 3) | 0) !== last - 3)));

const N_TWIST = 2187, N_FLIP = 2048, N_FRTOBR = 11880, N_SLICE = 495;
const N_URFTODLF = 20160, N_URTODF = 20160, N_URTOUL = 1320, N_UBTODF = 1320;
// The solved slice is combination 494 (slots 8,9,10,11): a phase-2 FRtoBR value is
// 494*24 + b, b the order of the slice edges (0..23).
const SLICE_HOME = 494 * 24;

let TBL = null;
function initTables() {
  if (TBL) return TBL;
  const twist = buildMoveTable('twist', N_TWIST, ALL18);
  const flip = buildMoveTable('flip', N_FLIP, ALL18);
  const frtobr = buildMoveTable('frtobr', N_FRTOBR, ALL18);
  const urftodlf = buildMoveTable('urftodlf', N_URFTODLF, ALL18);
  const urtodf = buildMoveTable('urtodf', N_URTODF, MOVES2);
  const urtoul = buildMoveTable('urtoul', N_URTOUL, ALL18);
  const ubtodf = buildMoveTable('ubtodf', N_UBTODF, ALL18);
  // (URtoUL, UBtoDF) -> URtoDF, for the phase-1 leaf: the two three-edge groups
  // rejoin into the six-edge group. -1 when the two groups claim one slot.
  const merge = new Int32Array(336 * 336).fill(-1);
  const a = solvedState(), b = solvedState();
  for (let x = 0; x < 336; x++) {
    permSet(a.ep, 0, 2, 12, x);
    for (let y = 0; y < 336; y++) {
      permSet(b.ep, 3, 5, 12, y);
      let bad = false;
      for (let i = 0; i < 12; i++) if (a.ep[i] !== -1 && b.ep[i] !== -1) { bad = true; break; }
      if (bad) continue;
      const ep = new Int8Array(12);
      for (let i = 0; i < 12; i++) ep[i] = a.ep[i] !== -1 ? a.ep[i] : b.ep[i];
      // Fill the rest with the edges neither group owns, in order.
      const rest = [6, 7, 8, 9, 10, 11].filter((v) => !ep.includes(v));
      let ri = 0;
      for (let i = 0; i < 12; i++) if (ep[i] === -1) ep[i] = rest[ri++];
      merge[x * 336 + y] = urtodfGet(ep);
    }
  }
  // Breadth-first pruning tables: distance to the subgroup (phase 1) and to
  // solved inside phase 2. A queue, not a rescan: every state is settled once.
  // The phase-1 root is the solved state (twist/flip 0, slice 494 — the slice
  // combination of the solved cube in this ranking), not index 0.
  const prune = (size, moves, next, root = 0) => {
    const tab = new Uint8Array(size).fill(255);
    const q = new Int32Array(size);
    let head = 0, tail = 0;
    tab[root] = 0; q[tail++] = root;
    while (head < tail) {
      const i = q[head++], d = tab[i];
      for (const m of moves) {
        const j = next(i, m);
        if (j >= 0 && tab[j] === 255) { tab[j] = d + 1; q[tail++] = j; }
      }
    }
    return tab;
  };
  const sliceTwist = prune(N_SLICE * N_TWIST, ALL18, (i, m) => {
    const slice = i % N_SLICE, tw = Math.floor(i / N_SLICE);
    return twist[tw * 18 + m] * N_SLICE + Math.floor(frtobr[(slice * 24) * 18 + m] / 24);
  }, N_SLICE - 1);
  const sliceFlip = prune(N_SLICE * N_FLIP, ALL18, (i, m) => {
    const slice = i % N_SLICE, fl = Math.floor(i / N_SLICE);
    return flip[fl * 18 + m] * N_SLICE + Math.floor(frtobr[(slice * 24) * 18 + m] / 24);
  }, N_SLICE - 1);
  const sliceUrf = prune(24 * N_URFTODLF * 2, MOVES2, (i, m) => {
    const p = i % 2, s = Math.floor(i / 2) % 24, c = Math.floor(i / 2 / 24);
    const nb = frtobr[(SLICE_HOME + s) * 18 + m] - SLICE_HOME;
    if (nb < 0 || nb > 23) return -1;
    return (urftodlf[c * 18 + m] * 24 + nb) * 2 + PARITY_MOVE[p][m];
  });
  const sliceUrt = prune(24 * N_URTODF * 2, MOVES2, (i, m) => {
    const p = i % 2, s = Math.floor(i / 2) % 24, c = Math.floor(i / 2 / 24);
    const nb = frtobr[(SLICE_HOME + s) * 18 + m] - SLICE_HOME;
    if (nb < 0 || nb > 23) return -1;
    return (urtodf[c * 18 + m] * 24 + nb) * 2 + PARITY_MOVE[p][m];
  });
  TBL = { twist, flip, frtobr, urftodlf, urtodf, urtoul, ubtodf, merge, sliceTwist, sliceFlip, sliceUrf, sliceUrt };
  return TBL;
}

// ------------------------------------------------------------------ the search
// Two-phase search with a fixed node budget. Phase 1 walks to the subgroup by
// iterative deepening (depth at most 12 — every cube reaches it within that);
// at each leaf, phase 2 is tried at every depth from its lower bound up to the
// phase-2 cap of 11, while the total stays under the best length found. It keeps
// going after the first solution, so a longer budget finds shorter ones. `first`
// stops at the first solution (the fallback path). Returns move numbers or null.

const D1_MAX = 12;
const D2_CAP = 11;

function searchTwoPhase(c, nodes, first) {
  const t = initTables();
  const flip0 = flipGet(c.eo), twist0 = twistGet(c.co), frtobr0 = permGet(c.ep, 8, 11, 12);
  const slice0 = Math.floor(frtobr0 / 24);
  const parity0 = cornerParity(c.cp);
  const urftodlf0 = permGet(c.cp, 0, 5, 8);
  const urtoul0 = permGet(c.ep, 0, 2, 12);
  const ubtodf0 = permGet(c.ep, 3, 5, 12);
  const path = new Int8Array(64);
  let best = null, bestLen = 23, spent = 0, stop = false;
  const dist1 = (fl, tw, sl) => Math.max(t.sliceFlip[fl * N_SLICE + sl], t.sliceTwist[tw * N_SLICE + sl]);
  const dist2 = (ud, uc, fb, p) => {
    const s2 = fb - SLICE_HOME;
    return Math.max(t.sliceUrt[(ud * 24 + s2) * 2 + p], t.sliceUrf[(uc * 24 + s2) * 2 + p]);
  };
  function phase2(depth, togo, ud, uc, fb, p, last) {
    if (++spent > nodes) { stop = true; return false; }
    if (togo === 0) return dist2(ud, uc, fb, p) === 0;
    if (dist2(ud, uc, fb, p) > togo) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (phase2(depth + 1, togo - 1, t.urtodf[ud * 18 + m], t.urftodlf[uc * 18 + m], t.frtobr[fb * 18 + m], PARITY_MOVE[p][m], (m / 3) | 0)) return true;
      if (stop) return false;
    }
    return false;
  }
  function leaf(d1) {
    let uc = urftodlf0, fb = frtobr0, p = parity0, uu = urtoul0, ub = ubtodf0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      uc = t.urftodlf[uc * 18 + m];
      fb = t.frtobr[fb * 18 + m];
      p = PARITY_MOVE[p][m];
      uu = t.urtoul[uu * 18 + m];
      ub = t.ubtodf[ub * 18 + m];
    }
    if (uu >= 336 || ub >= 336) return;
    const ud = t.merge[uu * 336 + ub];
    if (ud < 0) return;
    const d2min = dist2(ud, uc, fb, p);
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const hi = Math.min(D2_CAP, bestLen - d1 - 1);
    for (let d2 = d2min; d2 <= hi; d2++) {
      if (phase2(d1, d2, ud, uc, fb, p, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        if (first) stop = true;
        return;
      }
      if (stop) return;
    }
  }
  function phase1(depth, togo, fl, tw, sl, last) {
    if (++spent > nodes) { stop = true; return; }
    if (togo === 0) {
      if (dist1(fl, tw, sl) === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) leaf(depth);
      return;
    }
    if (dist1(fl, tw, sl) > togo) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(depth + 1, togo - 1, t.flip[fl * 18 + m], t.twist[tw * 18 + m], Math.floor(t.frtobr[sl * 24 * 18 + m] / 24), (m / 3) | 0);
      if (stop) return;
    }
  }
  for (let d1 = 0; d1 <= D1_MAX && d1 < bestLen && !stop; d1++) phase1(0, d1, flip0, twist0, slice0, 6);
  return best;
}

// ------------------------------------------------------------------ whole-cube turns
// Solving with a different pair of faces as the phase-1 axis (U/D, R/L or F/B)
// finds different solutions: the subgroup changes, the search tree changes.
// A whole-cube turn relabels faces and moves facelets: the sticker at (p, n)
// moves to (R(p), R(n)) and its colour is relabelled by the same turn.
function faceMapOf(R) {
  const m = {};
  for (const fc of FACES) {
    const n2 = R(FN[fc]);
    m[fc] = [...FACES].find((k) => FN[k].join() === n2.join());
  }
  return m;
}
function rotateFacelets(s, R) {
  const pi = faceMapOf(R);
  const out = new Array(54);
  for (let i = 0; i < 54; i++) out[LOOKUP.get(pkey(R(FP[i]), R(FN2[i])))] = pi[s[i]];
  return out.join('');
}
// The two axis swaps: about F (U<->R) and about R the other way (U<->F).
const AXIS_TURNS = [null, rotZ(-1), rotX(1)];
function unmapMoves(moves, fm) {
  const inv = {};
  for (const k in fm) inv[fm[k]] = k;
  return moves.map((m) => FACES.indexOf(inv[FACES[(m / 3) | 0]]) * 3 + (m % 3));
}

const PER_AXIS_NODES = 7000000;
const FALLBACK_NODES = 100000000;

function solveCube(cube) {
  initTables();
  const facelets = faceletsOf(cube);
  let best = null;
  for (const R of AXIS_TURNS) {
    // A 14-move solution already scores the maximum (par is at least 14), so
    // there is nothing left to gain from the other axes.
    if (best && best.length <= 14) break;
    let c = cube, fm = null;
    if (R) {
      const turned = cubeFromFacelets(rotateFacelets(facelets, R));
      if (!turned) continue;
      c = turned;
      fm = faceMapOf(R);
    }
    const moves = searchTwoPhase(c, PER_AXIS_NODES, false);
    if (moves) {
      const back = fm ? unmapMoves(moves, fm) : moves;
      if (!best || back.length < best.length) best = back;
    }
  }
  if (!best) {
    // Should not happen at this budget; a first-solution-only search as a net.
    const moves = searchTwoPhase(cube, FALLBACK_NODES, true);
    if (moves) best = moves;
  }
  return best;
}

// ------------------------------------------------------------------ driver

const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

function main() {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  initTables();
  for (const id of readdirSync(I).sort()) {
    let moves = null;
    try {
      const cube = cubeFromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
      if (cube === null) throw new Error(id + '/cube.txt names no cube');
      moves = solveCube(cube);
    } catch {
      moves = null;
    }
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), (moves ?? []).map(moveName).join(' ') + '\n');
  }
}

const isMain = process.argv[1] && import.meta.url === new URL('file://' + process.argv[1]).href;
if (isMain) main();

export { cubeFromFacelets, faceletsOf, solvedState, applyMove, initTables, searchTwoPhase, solveCube, FACE_PERM, permGet, permSet, urtodfGet, urtodfSet, twistGet, flipGet, rotateFacelets, faceMapOf };
