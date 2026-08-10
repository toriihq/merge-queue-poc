# Merge queue POC — test plan

| # | Question | How to test | Result |
|---|---|---|---|
| 1 | Does CircleCI build `gh-readonly-queue/**`? | Push a branch with that prefix by hand | |
| 2 | Does it report a status on a non-PR branch push? | Check the commit's checks in the GitHub UI | |
| 3 | Does `master...HEAD` select the union of a batch? | Queue 3 PRs touching different projects, read the generated config | |
| 4 | Does `isOnMaster` filter `_package` off queue branches? | Queue a PR touching only `src/`; look for `*_package` jobs | |
| 5 | Does `HEAD~1` under-select after a batch fast-forward? | Land a 3-PR batch, inspect the master pipeline's job list | |
| 6 | Cost of a mid-batch failure | Queue 3 PRs, middle one contains `FAIL`; count pipelines | |
| 7 | Is the tested SHA the SHA that lands? | Compare queue branch tip to `master` after merge | |
| 8 | Does a failed setup pipeline stall the queue? | Break `create-dynamic-config.js` on a branch, queue it | |

## Phase 1 — reproduce
Run with the generator exactly as ported (bugs included).

## Phase 2 — fix
Apply the two fixes, re-run Q4 and Q5, confirm they flip.
