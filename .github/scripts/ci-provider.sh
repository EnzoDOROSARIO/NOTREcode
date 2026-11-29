#!/usr/bin/env bash
# Decide whether this CI provider runs the `ci` workflow for this commit, so one push never pays two providers.
#
# `.github/ci-provider` names the one provider that runs it: `github` (GitHub Actions, on `ubuntu-latest` or the runner the
# `CI_RUNNER` variable names) or `circleci` (CircleCI running `.github/workflows/ci.yml` as its pipeline). Both providers
# read the same file at the same commit, so flipping it in one commit moves every later push. An explicit
# `workflow_dispatch` (GitHub's "Run workflow", a CircleCI API or web-app run) always runs where it was asked for.
#
# CircleCI is recognised by its `CIRCLECI` variable or by `GITHUB_RUN_ID`, which it fills with a pipeline UUID where GitHub
# has a number (https://circleci.com/docs/guides/orchestrate/use-a-github-actions-workflow-file-as-your-pipeline-configuration/).
#
# Writes `provider=` and `selected=` to `$GITHUB_OUTPUT`; an unreadable or unknown switch fails the job with the fix.
set -euo pipefail

switch_file=${CI_PROVIDER_FILE:-.github/ci-provider}
here=github
if [[ -n "${CIRCLECI:-}" || "${GITHUB_RUN_ID:-}" == *-* ]]; then
  here=circleci
fi

wanted=$(tr -d '[:space:]' <"$switch_file" 2>/dev/null || true)
case "$wanted" in
  github | circleci) ;;
  *)
    echo "::error title=unknown CI provider::$switch_file holds '$wanted'; write github or circleci in it (plans/work/ci-providers.md)"
    exit 1
    ;;
esac

selected=false
if [[ "$wanted" == "$here" || "${GITHUB_EVENT_NAME:-}" == workflow_dispatch ]]; then
  selected=true
else
  echo "::notice title=CI runs on $wanted::$switch_file selects $wanted, so this $here run skips every job"
fi

{
  echo "provider=$here"
  echo "selected=$selected"
} >>"${GITHUB_OUTPUT:?GITHUB_OUTPUT names the step output file}"
