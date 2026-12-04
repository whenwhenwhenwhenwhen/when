# Repository maintenance

Shared controllers, workflow steps, Renovate rules and their tests live in
[repo-automation](https://github.com/yuzuyuzuyu/repo-automation).
See its [maintenance policy](https://github.com/yuzuyuzuyu/repo-automation/blob/main/docs/maintenance.md)
for age gates, lockfiles, remediation windows, bounded retries and issue behavior.

This repository keeps scan targets, stable SARIF categories, CI/publisher names
and the retry allowlist in [`maintenance.json`](maintenance.json). Workflow
wrappers preserve local schedules, permissions and check names. Build and deploy
logic and project-specific Renovate exceptions stay here.

Renovate runs hourly with protected GitHub-native automerge. Required checks
include `Dependency update safety`, which verifies artifact generation and
Renovate age/internal checks on the exact PR revision.
The `PR CI` workflow runs the required build and test jobs for pull requests.
Its completion triggers `Dependency update safety`. The `CI` workflow runs
the same build and test jobs for merge groups and pushes to `main`.

The merge queue requires those checks before admission. On each merge-group
commit, CI tests the combined changes and the queue workflow reports the
dependency check for that commit.

Actions use a full release commit SHA and presets use its version tag. Renovate
proposes updates; edit shared behavior in repo-automation instead of copying
scripts into this repository. Keep local scan category and workflow names stable.
