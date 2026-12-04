---
name: test-audit
description: Use whenever writing, changing, reviewing, or sweeping tests in DROIDEX. Gates new tests at write time and audits existing suites for duplicate, implementation-coupled, or low-value tests.
---

# Test Audit

Two modes, one value bar. **Authoring** gates every new or changed test.
**Audit** prunes an existing surface. Optimize for confidence and maintenance
cost, not deletion count. Never read, edit, move, inventory, or audit
`sidecar/regression/`; it is held out and mechanically guarded.

## Authoring gate

Before adding a test, answer all four. A missing answer means do not add it.

1. What observable behavior, invariant, or cross-process contract does it
   protect?
2. What credible regression makes it fail?
3. Why does existing coverage not already catch it? Each contract has one owner
   suite at the narrowest entry point. A second layer needs distinct wiring,
   targeting, or race risk the owner cannot reach. Prefer a row in an existing
   table over a near-duplicate test.
4. Does it require a production seam no production caller needs? Then test the
   real boundary instead.

A test that breaks under a behavior-preserving refactor asserts implementation;
rewrite it at the owner. An uncovered nontrivial bug gets one regression test
that fails on the pre-fix code for the intended reason.

## Junk patterns

Delete or rewrite assertion-free coverage probes, self-comparisons, exact
source/import checks, private-helper tests duplicated at a boundary, facade
replays of module contracts, exact fake call-sequence assertions without a
distinct outcome, expected values produced by the helper under test, fakes that
implement the asserted behavior, negative tests that pass for unrelated
reasons, names broader than their assertions, sleeps or wall-clock thresholds,
and production code whose only callers are tests.

Keep tests that independently guard data integrity, history persistence,
session targeting, ordering, cancellation, cleanup, security boundaries, or
sidecar/renderer/Electron contracts. Static or slow alone is not a reason to
delete. A retained test failing on the baseline is a possible product bug:
reproduce it; do not delete it.

## Audit procedure

1. Record baseline line counts, test counts, runtime, and coverage before a
   sweep.
2. Split work along production owners, with one owner per file at a time.
3. Read each test with its production owner and callers. Mark it retain, fix,
   consolidate, or delete, naming the remaining proof. Judge assertions, not
   names.
4. Keep one keeper suite per contract, retire redundant layers, and delete
   helpers or test-only production seams that become unused.
5. After moving proof, compare focused coverage. For a contract whose proof
   moved, mutate the production owner once, confirm the keeper fails, then
   restore it.

## Handoff

Report categories removed, production simplifications, retained false
positives, proof run, test versus production LOC before and after, coverage
before and after, and named follow-ups.
