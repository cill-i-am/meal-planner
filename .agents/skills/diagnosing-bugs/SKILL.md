---
name: diagnosing-bugs
description: Diagnosis loop for hard bugs and performance regressions. Use when the user says "diagnose"/"debug this", or reports something broken/throwing/failing/slow.
---

# Diagnosing Bugs

Use the steps that establish the reported symptom, its cause and the outcome of any authorized fix.

When exploring the codebase, read `GLOSSARY.md` (if it exists) to get a clear mental model of the relevant modules, and check ADRs in the area you're touching.

## Redact

This skill has you show commands, outputs and captured artifacts. **Redact every secret first**: write `<REDACTED>` in its place. Build loops against env vars, so the credential stays in the environment rather than in what you show. Captured artifacts carry auth headers: quote only the lines that carry the signal.

Use other authorized evidence if redaction leaves a gap. Ask only for the minimum missing, sanitized evidence.

## Phase 1: Build a feedback loop

Prefer a repeatable check at the affected entry point. Assert the reported symptom so the check can distinguish broken from corrected behavior.

### Ways to construct one, in roughly this order

1. **Failing test** at whatever seam reaches the bug: unit, integration, e2e.
2. **Curl / HTTP script** against a running dev server.
3. **CLI invocation** with a fixture input, diffing stdout against a known-good snapshot.
4. **Headless browser script** (Playwright / Puppeteer) that drives the UI and asserts on DOM/console/network.
5. **Replay a captured trace.** Use an authorized, sanitized fixture in isolation.
6. **Throwaway harness.** Spin up a minimal subset of the system (one service, mocked deps) that exercises the bug code path with a single function call.
7. **Property / fuzz loop.** Generate bounded inputs and record a failing case or seed for replay.
8. **Bisection harness.** If the bug appeared between two known states (commit, dataset, version), automate "boot at state X, check, repeat" so you can `git bisect run` it.
9. **Differential loop.** Run the same input through old-version vs new-version (or two configs) and diff outputs.
10. **Human interaction.** If the relevant step genuinely requires a person, ask for that step and its redacted outcome. Use `scripts/hitl-loop.template.sh` if useful.

### Tighten the loop

Treat the loop as a product. Once you have _a_ loop, **tighten** it:

- Can I make it faster? (Cache setup, skip unrelated init, narrow the test scope.)
- Can I make the signal sharper? (Assert on the specific symptom, not "didn't crash".)
- Can I make it more deterministic? (Pin time, seed RNG, isolate filesystem, freeze network.)

### Non-deterministic bugs

For intermittent failures, bound safe repetitions and record the conditions, attempts and observed failure rate.

### When you genuinely cannot build a loop

If a setup error is reversible, correct it within scope and rerun the same check. If reproduction remains unavailable, record what you tried and which claim remains unverified. Inspect source and sanitized records, label hypotheses as provisional and continue independent authorized checks. Request only the missing prerequisite. Respect access denials and approval requirements for instrumentation.

### When reproduction is available

Record the command, inputs and redacted result. Check the original symptom before and after the change. A successful process exit alone cannot establish a fix.

## Phase 2: Reproduce + minimise

When you have a reproduction, check the following.

- [ ] The loop produces the failure mode the **user** described, not a different failure that happens to be nearby. Wrong bug = wrong fix.
- [ ] The failure is reproducible across multiple runs (or, for non-deterministic bugs, reproducible at a high enough rate to debug against).
- [ ] You have captured the exact symptom (error message, wrong output, slow timing) so later phases can verify the fix actually addresses it.

### Minimise

Once it's red, shrink the repro to the **smallest scenario that still goes red**. Cut inputs, callers, config, data, and steps **one at a time**, re-running the loop after each cut, and keep only what's load-bearing for the failure.

Why bother: a minimal repro shrinks the hypothesis space in Phase 3 (fewer moving parts left to suspect) and becomes the clean regression test in Phase 5.

Keep enough of the original scenario to reproduce the symptom. Stop reducing when further simplification no longer helps distinguish causes.

## Phase 3: Hypothesise

Test the strongest explanation first. Compare alternatives when the evidence leaves more than one credible cause.

Each hypothesis must be **falsifiable**: state the prediction it makes.

> Format: "If <X> is the cause, then <changing Y> will make the bug disappear / <changing Z> will make it worse."

Revise the hypothesis when results contradict its prediction.

## Phase 4: Instrument

Each probe must map to a specific prediction from Phase 3. **Change one variable at a time.**

Tool preference:

1. **Debugger / REPL inspection** if the env supports it. One breakpoint beats ten logs.
2. **Targeted logs** at the boundaries that distinguish hypotheses.
3. Never "log everything and grep".

**Tag every debug log** with a unique prefix, e.g. `[DEBUG-a4f2]`. Cleanup at the end becomes a single grep. Untagged logs survive; tagged logs die.

**Perf branch.** For performance regressions, logs are usually wrong. Instead: establish a baseline measurement (timing harness, `performance.now()`, profiler, query plan), then bisect. Measure first, fix second.

## Phase 5: Fix + regression test

When a fix is authorized and there is a **correct seam**, write the regression test before the fix. For diagnosis alone, report the finding and suggested check.

A correct seam is one where the test exercises the **real bug pattern** as it occurs at the call site. If the only available seam is too shallow (single-caller test when the bug needs multiple callers, unit test that can't replicate the chain that triggered the bug), a regression test there gives false confidence.

**If no correct seam exists, that itself is the finding.** Note it. The codebase architecture is preventing the bug from being locked down. Flag this for the next phase.

For an authorized fix with a correct seam, verify the following steps.

1. Turn the minimised repro into a failing test at that seam.
2. Watch it fail.
3. Apply the fix.
4. Watch it pass.
5. Re-run the Phase 1 feedback loop against the original (un-minimised) scenario.

## Phase 6: Cleanup

Before closing a fix, report what passed and what remains unverified.

- [ ] Verify that the original scenario passes after the fix. If a rerun is unavailable, report the fix as unverified and name the next check.
- [ ] Regression test passes (or absence of seam is documented)
- [ ] All `[DEBUG-...]` instrumentation removed (`grep` the prefix)
- [ ] Remove only temporary artifacts you created for this investigation, preserving any requested evidence
- [ ] Summarize the supported cause, evidence and remaining uncertainty in the handoff.
