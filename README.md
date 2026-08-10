# merge-queue-poc

Throwaway repo for testing **GitHub merge queue** against **CircleCI dynamic config**.
Contains no production code — synthetic projects with echo-only CI jobs.

## What this reproduces

- A setup pipeline that generates `continue-config.yml` from changed workspaces
- Per-project `.circleci/config.yml` files with prefix-namespaced jobs
- A single workflow-level status, `build-and-deploy`, as the required check
- `deploy` jobs filtered to `master` only
- **Deliberately ported bugs** — see `TESTPLAN.md` Q4 and Q5

## Forcing a failure

Any project containing a file named `FAIL` will fail its `unit-tests` job.
Used to test queue ejection and requeue behaviour.

<!-- poc -->
