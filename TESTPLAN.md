# Merge queue POC — test plan

| # | Question | How to test | Result |
|---|---|---|---|
| 1 | Does CircleCI build `gh-readonly-queue/**`? | Push a branch with that prefix by hand | **YES** — pipeline ran automatically on branch push |
| 2 | Does it report a status on a non-PR branch push? | Check the commit's checks in the GitHub UI | **YES** — `build-and-deploy` + `trigger-changed-packages` as check-runs from `circleci-checks`, stable names |
| 3 | Does `master...HEAD` select the union of a batch? | Queue 3 PRs touching different projects, read the generated config | **YES** — confirmed in real queue; entries built cumulative unions (6 / 11 / 17 jobs) |
| 4 | Does `isOnMaster` filter `_package` off queue branches? | Queue a PR touching only `src/`; look for `*_package` jobs | **CONFIRMED BROKEN** → **FIXED**, see below |
| 5 | Does `HEAD~1` under-select after a batch fast-forward? | Land a 3-PR batch, inspect the master pipeline's job list | **CONFIRMED BROKEN** — `svc-charlie` merged but never deployed → **FIXED** via `BASE_REVISION` |
| 6 | Cost of a mid-batch failure | Queue 3 PRs, middle one contains `FAIL`; count pipelines | not yet run |
| 7 | Is the tested SHA the SHA that lands? | Compare queue branch tip to `master` after merge | **YES** — queue tip `8d8d522f` == master, byte-identical. Fast-forward confirmed |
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

## Q5 — detail

`since = 'HEAD~1'` on master. A merge-queue batch fast-forwards master over N
commits at once, so the diff saw only the last PR.

Demonstrated: a 3-PR batch landed as `ec1ba25e -> 8d8d522f` (3 commits). The
master pipeline built `lib-two`, `svc-alpha`, `svc-bravo` — **`svc-charlie` was
absent**, so `svc-charlie_deploy` never ran. PR #2 merged and was never
deployed. Green everywhere, no error.

**Fixed** using CircleCI's `pipeline.git.base_revision` (the branch's previous
head), passed in as `BASE_REVISION`.

Because that value is documented as intermittently empty, the generator
**fails safe by widening**: an unusable base builds *every* workspace rather
than falling back to `HEAD~1`. On master, over-building costs credits;
under-building strands a merge.

Not fixed by this: if a master pipeline fails, the next push's base revision
skips that range and those projects are never rebuilt. The robust form is to
diff each project against its own last successful deploy — deferred, needs the
atomic-deployment tracker.

## Cost finding — batching is superlinear

Queue entries build the cumulative union of everything ahead of them:

| entry | contains | jobs |
|---|---|---:|
| pr-1 | svc-alpha | 6 |
| pr-2 | + svc-charlie | 11 |
| pr-3 | + lib-two -> svc-bravo | 17 |
| | total | **34** |

Batch work grows roughly quadratically in batch depth, not linearly. Any savings
model pricing a queue attempt at "one PR's worth" is optimistic. Worth testing
`grouping_strategy: HEADGREEN` (only the head of the merge group must pass)
against the current `ALLGREEN`.
