# rubiks-cube-solver-01

A deterministic Rubik's Cube solver for the make.fun Rubik's Cube solver
bounty (29 Nov 2026). One program, `main.ts`, solves 10 scrambled cubes in
a single run on Node 22 with the standard library only.

## Method

A compact, single-file, synchronous two-phase solver in the spirit of Chen
Shuang's min2phase (dual licensed GPLv3 or MIT; this code uses the MIT
option, copyright (c) 2023 Chen Shuang, see the header of `main.ts`), built
on the coordinate and pruning-table machinery of Herbert Kociemba's
two-phase algorithm as cubejs 1.3.2 implements it (MIT). It tries 6
orientation trials (3 UD axes x cube/inverse), single-move pre-moves, and
keeps probing after the first solution to find a shorter one. All tables
are built at runtime, so the repository stays small. Every search budget
is a node count, never the wall clock, so two runs produce byte-identical
output.

## Practice set results

House baseline (kit two-phase, first solution at most 22 moves):
score 564,967, lengths 21,22,22,22,22,22,22,22,22,21.

This solver: score 707,897, lengths 16,19,18,20,18,19,20,19,20,17
(mean 18.6), runtime about 16 seconds for all 10 cubes on the build
machine, well inside the 60 second limit.

## Run

    node main.ts

Reads `/input/i001..i010/cube.txt` (or `$MAKEFUN_INPUT_DIR`) and writes
`/output/<id>/solution.txt` (or `$MAKEFUN_OUTPUT_DIR`).
