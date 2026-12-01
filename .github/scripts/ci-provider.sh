#!/usr/bin/env bash
# Decide which CI lane runs the `ci` workflow for this commit, so one push never pays two providers and never waits on a
# spent free allowance. plans/work/ci-providers.md has the design.
#
# Lanes: `sengi` (GitHub Actions on the runner label in the `CI_RUNNER` variable), `github` (GitHub-hosted
# `ubuntu-latest`) and `circleci` (CircleCI running `.github/workflows/ci.yml` as its pipeline). `.github/ci-provider`
# holds `auto` (the first lane with free allowance left, in that order) or one lane name to force it. Both providers run
# this script in their `changes` job and select themselves only when the lane is theirs; an explicit `workflow_dispatch`
# always runs where it was asked for.
#
# The allowance readings are free:
# - sengi exposes no API, and a spent allowance leaves jobs queued forever. A job on its label that waited
#   `CI_QUEUE_LIMIT_MINUTES` (5) without a runner this UTC month marks it out until a later job on it gets a runner; a
#   new month, or a stuck job leaving the last runs, tries it again. Runs stuck past the limit are cancelled here.
# - github: a GitHub-hosted job refused without a runner this month (GitHub refuses at once when minutes are spent),
#   and, with `CI_LANE_GITHUB_TOKEN` (Plan: read), the account's billed Linux minutes against `CI_GITHUB_FREE_MINUTES`
#   (2000) less `CI_GITHUB_RESERVE_MINUTES` (60).
# - circleci needs none: at 0 credits CircleCI refuses its own jobs, so this script does not run there at all.
# The job list comes from the Actions API: `GH_TOKEN` on GitHub; CircleCI's own token cannot read Actions, so there it
# needs `CI_LANE_GITHUB_TOKEN` (Actions: read and write) or `auto` never falls back to it.
#
# A push to `main` that is no longer main's head is not selected either: the newer push runs the same jobs on a tree that
# contains this one. No answer, a schedule, a dispatch or a `[full-ci]` tip always runs.
#
# On CircleCI a push runs nothing at all: hundreds of landings a day spent 8,342 credits of the Free plan's 30,000 in two
# days, so `tooling/ci-circleci/throttle.ts` starts main's pipeline through the CircleCI API instead, and that run arrives
# here as a `workflow_dispatch`. A push that must run anyway carries `[full-ci]` in its tip. GitHub is unchanged.
#
# Writes `provider=`, `lane=`, `selected=` and `runner=` (the GitHub `runs-on` label) to `$GITHUB_OUTPUT`; an unknown
# switch fails the job with the fix.
set -euo pipefail

# Every reading below goes through `jq`, so a runner image without it must name the miss and the install step instead of
# dying at the first `jq` with a `command not found`.
if ! command -v jq >/dev/null 2>&1; then
  echo "::error title=jq is missing::jq is missing: install it (nix shell nixpkgs#jq) or run on the CI image"
  exit 2
fi

switch_file=${CI_PROVIDER_FILE:-.github/ci-provider}
api=${GITHUB_API_URL:-https://api.github.com}
repo=${GITHUB_REPOSITORY:-}
limit=$((${CI_QUEUE_LIMIT_MINUTES:-5} * 60))
now=${CI_LANE_NOW:-$(date -u +%s)}
month=$(jq -rn --argjson n "$now" '$n | strftime("%Y-%m-01T00:00:00Z")')
sengi_label=${CI_RUNNER:-}
[[ "$sengi_label" == ubuntu-* ]] && sengi_label=

here=github
if [[ -n "${CIRCLECI:-}" || "${GITHUB_RUN_ID:-}" == *-* ]]; then
  here=circleci
fi
# GitHub's own token reads and cancels Actions runs; CircleCI's cannot, so it uses the owner's token when one is set.
actions_token=${GH_TOKEN:-}
if [[ "$here" == circleci ]]; then
  actions_token=${CI_LANE_GITHUB_TOKEN:-}
fi

get() {
  curl -fsS --max-time 15 -H "Authorization: Bearer $2" -H 'Accept: application/vnd.github+json' "$api/$1" 2>/dev/null
}

wanted=$(tr -d '[:space:]' <"$switch_file" 2>/dev/null || true)
case "$wanted" in
  auto | sengi | github | circleci) ;;
  *)
    echo "::error title=unknown CI provider::$switch_file holds '$wanted'; write auto, sengi, github or circleci in it (plans/work/ci-providers.md)"
    exit 1
    ;;
esac
if [[ "$wanted" == sengi && "$here" == github && -z "$sengi_label" ]]; then
  echo "::error title=no Sengi label::$switch_file selects sengi but the CI_RUNNER repository variable is unset; set it to the Sengi label or write auto"
  exit 1
fi

# Every job of this month's last runs and of every run still waiting, so a stuck run is seen however old it is.
jobs='[]'
if [[ -n "$repo" && -n "$actions_token" ]]; then
  runs=$(for query in "created=%3E%3D${month%T*}" status=queued status=in_progress; do
    get "repos/$repo/actions/workflows/ci.yml/runs?per_page=10&$query" "$actions_token" | jq -r '.workflow_runs[]?.id' || true
  done | sort -u | grep -vxF "${GITHUB_RUN_ID:-none}" || true)
  jobs=$(for run in $runs; do
    get "repos/$repo/actions/runs/$run/jobs?per_page=100" "$actions_token" | jq -c --arg run "$run" '[.jobs[]? | . + {run: $run}]' || true
  done | jq -s 'add // []')
fi

readings=$(jq -c --argjson now "$now" --argjson limit "$limit" --arg month "$month" --arg sengi "$sengi_label" '
  def lane: if any(.labels[]?; . == $sengi or ($sengi == "" and startswith("sengi-"))) then "sengi"
    elif any(.labels[]?; startswith("ubuntu-")) then "github" else "other" end;
  def waited: (if .completed_at then (.completed_at | fromdateiso8601) else $now end) - (.created_at | fromdateiso8601);
  map(. + {lane: lane, placed: ((.runner_name // "") != "")})
  | map(. + {stuck: (.lane == "sengi" and (.placed | not) and waited >= $limit and (.status != "completed" or .conclusion == "cancelled"))})
  | map(. + {event: (if .placed then "ok" elif .stuck or (.lane == "github" and .conclusion == "failure") then "out" else null end)}) as $jobs
  | def state($lane): [$jobs[] | select(.lane == $lane and .event != null and .created_at >= $month)] | sort_by(.created_at) | (last | .event) // "unknown";
  { sengi: state("sengi"), github: state("github"),
    stuck: [$jobs[] | select(.stuck and .status != "completed") | .run] | unique }' <<<"$jobs")
sengi=$(jq -r .sengi <<<"$readings")
github=$(jq -r .github <<<"$readings")

if [[ -n "${CI_LANE_GITHUB_TOKEN:-}" && "$github" != out ]]; then
  owner=${GITHUB_REPOSITORY_OWNER:-${repo%%/*}}
  period=$(jq -rn --argjson n "$now" '$n | strftime("year=%Y&month=") + ($n | strftime("%m") | tonumber | tostring)')
  minutes=$(get "users/$owner/settings/billing/usage?$period" "$CI_LANE_GITHUB_TOKEN" |
    jq '[.usageItems[]? | select(.product == "actions" and (.sku | test("linux"; "i")) and (.unitType | test("^minutes?$"; "i"))) | .quantity] | add // 0' || true)
  if [[ "$minutes" =~ ^[0-9]+$ ]] && ((minutes >= ${CI_GITHUB_FREE_MINUTES:-2000} - ${CI_GITHUB_RESERVE_MINUTES:-60})); then
    github=out
  fi
fi

for run in $(jq -r '.stuck[]' <<<"$readings"); do
  if curl -fsS --max-time 15 -X POST -H "Authorization: Bearer $actions_token" "$api/repos/$repo/actions/runs/$run/cancel" >/dev/null 2>&1; then
    echo "::notice title=stuck run cancelled::run $run waited over $((limit / 60)) min for a Sengi runner; the next push runs on another lane"
  fi
done

# CircleCI does not know whether GitHub has a Sengi label; GitHub only offers the lane when the variable names one.
sengi_usable=false
if [[ "$sengi" != out && (-n "$sengi_label" || "$here" == circleci) ]]; then
  sengi_usable=true
fi
lane=$wanted
if [[ "$wanted" == auto ]]; then
  if [[ "$sengi_usable" == true ]]; then
    lane=sengi
  elif [[ "$github" != out ]]; then
    lane=github
  else
    lane=circleci
  fi
  if [[ "$here" == circleci && -z "$actions_token" ]]; then
    echo "::warning title=CircleCI cannot see GitHub's lanes::auto cannot read the sengi and github lanes here: add CI_LANE_GITHUB_TOKEN to the CircleCI project's environment variables (create it at https://github.com/settings/tokens?type=beta, store it at https://app.circleci.com/settings/project/github/$repo/environment-variables; plans/work/ci-providers.md); until then auto never falls back to CircleCI"
  fi
  echo "::notice title=CI lane $lane::auto picked $lane (sengi $sengi, github $github)"
fi

owner_of_lane=github
[[ "$lane" == circleci ]] && owner_of_lane=circleci
selected=false
if [[ "$owner_of_lane" == "$here" || "${GITHUB_EVENT_NAME:-}" == workflow_dispatch ]]; then
  selected=true
else
  echo "::notice title=CI runs on $lane::$switch_file resolves to $lane, so this $here run skips every job"
fi

runner=ubuntu-latest
if [[ "$here" == github && ("$lane" == sengi || ("$lane" == circleci && "$sengi_usable" == true)) ]]; then
  runner=$sengi_label
fi

# CircleCI's push trigger now only starts this one job, which skips every later job and the whole run's credits
# (plans/work/ci-providers.md decision 10). The hourly throttle starts the pipeline through the CircleCI API, which
# arrives as a `workflow_dispatch` above; `[full-ci]` in the tip is the one way a push runs anyway.
if [[ "$selected" == true && "$here" == circleci && "${GITHUB_EVENT_NAME:-}" == push ]] &&
  ! git log -1 --format=%B "${GITHUB_SHA:-HEAD}" 2>/dev/null | grep -qF '[full-ci]'; then
  selected=false
  echo "::notice title=CircleCI runs a push only with [full-ci]::main is tested from the hourly throttle (node tooling/ci-circleci/throttle.ts --once) because a push spent 8,342 credits in two days; put [full-ci] in the tip to run this push"
fi

if [[ "$selected" == true && "${GITHUB_EVENT_NAME:-}" == push && "${GITHUB_REF:-}" == refs/heads/main ]] &&
  ! git log -1 --format=%B "${GITHUB_SHA:-HEAD}" 2>/dev/null | grep -qF '[full-ci]'; then
  head=$(curl -fsS --max-time 15 -H "Authorization: Bearer ${GH_TOKEN:-}" -H 'Accept: application/vnd.github.sha' \
    "$api/repos/$repo/commits/main" 2>/dev/null || true)
  if [[ "$head" =~ ^[0-9a-f]{40}$ && "$head" != "${GITHUB_SHA:-}" ]]; then
    selected=false
    echo "::notice title=superseded::main is now at $head; that push runs the jobs this one would"
  fi
fi

{
  echo "provider=$here"
  echo "lane=$lane"
  echo "selected=$selected"
  echo "runner=$runner"
} >>"${GITHUB_OUTPUT:?GITHUB_OUTPUT names the step output file}"
