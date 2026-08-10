# Merge queue POC — test plan

| # | Question | How to test | Result |
|---|---|---|---|
| 1 | Does CircleCI build `gh-readonly-queue/**`? | Push a branch with that prefix by hand | **YES** — pipeline ran automatically on branch push |
| 2 | Does it report a status on a non-PR branch push? | Check the commit's checks in the GitHub UI | **YES** — `build-and-deploy` + `trigger-changed-packages` as check-runs from `circleci-checks`, stable names |
| 3 | Does `master...HEAD` select the union of a batch? | Queue 3 PRs touching different projects, read the generated config | **YES (local)** — 3-PR batch selected alpha, charlie, lib-two **and** bravo via dependency fan-out. Pending confirmation in real queue |
| 4 | Does `isOnMaster` filter `_package` off queue branches? | Queue a PR touching only `src/`; look for `*_package` jobs | **CONFIRMED BROKEN** → **FIXED**, see below |
| 5 | Does `HEAD~1` under-select after a batch fast-forward? | Land a 3-PR batch, inspect the master pipeline's job list | not yet run |
| 6 | Cost of a mid-batch failure | Queue 3 PRs, middle one contains `FAIL`; count pipelines | not yet run |
| 7 | Is the tested SHA the SHA that lands? | Compare queue branch tip to `master` after merge | not yet run |
| 8 | Does a failed setup pipeline stall the queue? | Break `create-dynamic-config.js` on a branch, queue it | partially — a root-commit `HEAD~1` crash failed the setup workflow cleanly |

## Q4 — detail

`isOnMaster` was string equality against `'master'`. A queue branch is
`gh-readonly-queue/master/pr-N-<sha>`, so it was classified as a PR branch and
every `*_package` job got filtered to `only: [master, main]` — meaning no
artifact exists at the SHA that fast-forwards onto master.

Nastier than it looks: `hasPackagingChanges` short-circuits the condition, so
any batch touching `package.json` / lockfile packages correctly. The bug only
bites on **source-only** batches — intermittent, content-dependent, and silent
(green queue, green merge, master just rebuilds from scratch).

**Fixed** — `producesDeployableArtifacts` now covers `master` and
`gh-readonly-queue/**`. Named for the decision, not the branch.

## Deferred — the rest of artifact reuse

Fixing the filter makes the queue branch *build* the artifact. It does **not**
make master able to *use* it. CircleCI workspaces do not cross pipelines, and
the queue-branch pipeline and the master pipeline are separate pipelines — so
the handoff needs external storage keyed by SHA.

- [ ] **(2)** Queue-branch `_package` job uploads its artifact to S3 under `$CIRCLE_SHA1`
- [ ] **(3)** Master `_deploy` downloads from S3 at `$CIRCLE_SHA1` instead of requiring `_package`; master stops packaging entirely

Step 3 is where the ~986K credits/month actually lands, and it depends on the
merge queue's fast-forward guarantee — if the tested SHA were not the SHA that
lands, the S3 lookup would miss every time. That makes **Q7 a prerequisite** for
this work.

## Phase 1 — reproduce
Run with the generator exactly as ported (bugs included). Done for Q4.

## Phase 2 — fix
Apply the fixes, re-run and confirm they flip. Q4 fixed; BUG-5 (`HEAD~1`) still
present deliberately, pending Q5.
