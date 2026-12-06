# Trident — a Rubik's Cube solver

[![make.fun](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/manje26/rubiks-cube-solver-01-run-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/manje26/rubiks-cube-solver-01-run-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

A Rubik's Cube solver for make.fun's [“Build the best Rubik's Cube solver, 6 December 2026”](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206) bounty ($150 in USDC). One program answers 10 scrambled 3×3 cubes with short move strings in the half-turn metric.

**Practice set: 672,557 / 1,000,000** (house two-phase baseline: 585,405). All 10 cubes solved, in 18–21 moves each, in ~14 s wall — deterministic, two runs byte-identical.

## How it works

Trident is a two-phase solver (Kociemba's algorithm), written from scratch in one file, `main.ts` (Node 22, no dependencies):

- **Geometry first.** The six face turns are derived as 3D layer rotations; the cubie move tables are read off those rotations, so the cube model is built from the net, not copied from another solver.
- **Coordinates.** Corner twist (2,187), edge flip (2,048), slice edges (11,880), corner and edge permutation groups — each with its own move table, built at startup from the cubie model.
- **Pruning tables.** Breadth-first distances to the phase-1 subgroup and to solved inside phase 2, rebuilt on every run.
- **Search.** Phase 1 walks to the subgroup `<U, D, R2, F2, L2, B2>` by iterative deepening (depth ≤ 12); at each leaf, phase 2 is tried at every depth up to 11 while the total stays under the best length found. It keeps searching after the first solution, so a longer budget finds shorter ones.
- **Three axes.** The same search runs with U/D, R/L and F/B as the phase-1 axis (whole-cube turns) and keeps the shortest solution — the subgroup changes, so the trees find different answers. A 14-move solution already scores the maximum, so the search stops early then.
- **Fixed budget, never the clock.** Each axis gets exactly 7,000,000 search nodes. No wall-clock reads, no randomness, no environment reads — two executions write identical bytes.

## Run it

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

`main.ts` reads `/input/<id>/cube.txt` (or `MAKEFUN_INPUT_DIR`) and writes `/output/<id>/solution.txt` — a space-separated move string, at most 1,024 bytes.

## Screenshots

![Scrambled cube i001](screenshots/shot-scrambled-i001.png)
![i001 solved](screenshots/shot-solved-i001.png)
![Scrambled cube i008](screenshots/shot-scrambled-i008.png)
![Practice set run](screenshots/shot-solver-output.png)

## License

MIT. See [LICENSE](LICENSE).
