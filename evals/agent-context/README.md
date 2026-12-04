# Agent context evaluation harness

`preregistered.json` is the immutable evaluation protocol recorded before any
replicate launched. The probe tests are held out of every evaluation branch and
are copied into result worktrees only after agents finish.

The evaluation is not a product test suite. Do not wire these probes into the
normal test commands while replicates are running.
