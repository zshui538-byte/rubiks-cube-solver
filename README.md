# Rubik's Cube Solver

A deterministic two-phase (Kociemba) solver for the 3×3 Rubik's Cube, written from scratch in TypeScript. The whole solver is a single self-contained file — [`main.ts`](main.ts) — with no dependencies and no embedded table data: every coordinate, move table and pruning table is built at startup from the six basic turns.

## Results

Validated with the official scorer of the make.fun *“Build the best Rubik's Cube solver”* competition:

| Metric | This solver | Official baseline |
| --- | --- | --- |
| Practice-set score | **697,332** | 585,405 |
| Moves per cube | **18–20** | 20–22 |

- Won 3 out of 3 freshly generated random test sets, by 130k–170k points each.
- Solves a batch of 10 cubes in ~33 seconds (competition limit: 60 seconds).
- Fully deterministic: the search budget is counted in node expansions, never wall-clock time, so repeated runs produce byte-identical output.

## How it works

- **Phase 1** reduces the cube to the subgroup ⟨U, D, R2, F2, L2, B2⟩ (all orientations zero, middle-slice edges in the slice); **phase 2** solves the cube inside that subgroup.
- An improving loop then keeps searching for shorter solutions under a deterministic node budget, trying several axis views of the same cube (conjugate rotations). Every candidate is verified against the original cube before it is allowed to win, so the output is always a genuine solution.

## Interface

The solver follows the competition harness contract:

- **Input:** `$MAKEFUN_INPUT_DIR` (default `/input`) — one directory per cube, each containing a `cube.txt` with the 54-facelet state.
- **Output:** `$MAKEFUN_OUTPUT_DIR` (default `/output`) — writes a `solution.txt` per cube with space-separated moves, e.g. `R U2 F'`.

Run it locally (Node.js with TypeScript type-stripping; verified on Node 24):

```bash
MAKEFUN_INPUT_DIR=./input MAKEFUN_OUTPUT_DIR=./output node main.ts
```

## Status

Submitted to the [make.fun](https://make.fun) Rubik's Cube solver competition on 2026-12-06. It passed the official pre-checks and the first round of validity checks; final results are due by 2026-12-29.

## License

MIT
