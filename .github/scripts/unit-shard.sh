#!/usr/bin/env bash
# One `unit` shard of CI: which files it has to run, or why it runs the whole shard instead.
#
# `plans/work/ci-providers.md` section 7 has the decision and the measurements. In short: CI used to hand
# `--changed <base>` to Vitest, which re-derives the answer from the last run's record and cannot say why it refused.
# This script asks the landed selector instead — `node --run test:select` (`tooling/test-select/main.ts`,
# `plugins/project-checks/src/test-select.ts`) — decodes the answer, and turns every answer it cannot vouch for into a
# full shard: no base, an unknown base, a selector error, JSON no reader accepts, a record naming a path outside this
# checkout, an incomplete or foreign baseline. A selection that names nothing spawns no test process at all.
#
# A baseline is three cache entries, one per shard, published only by a green canonical-`main` run. All three must be
# present and agree with this run's epoch, provider, platform, lockfile and base commit: one missing entry means the
# baseline never completed, so the shard runs full rather than half-informed. A verdict is never read from the cache —
# it carries Vitest's per-file module record (`dependencies.json`, `experimental.recordDependencies`) and the manifest
# beside it, so a stale or foreign record can select the wrong files but can never pass a test.
#
#   map-key  print the exact cache key of one shard's baseline entry (restore and save both use it; nothing is prefixed)
#   run      install a restored baseline, select this shard's files, run them (or run the whole shard)
#   stage    write the directory `actions/cache/save` publishes for this shard, and print the key to save it under
#
# Selected paths reach `vitest` as separate argv entries, never through a shell, so a path in the checkout can never
# become syntax. Nothing here is `eval`ed.
set -euo pipefail

readonly SCHEMA='unit-map.v1'
readonly SHARDS='3'

script_dir=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd -P)
root=$(cd -- "$script_dir/../.." && pwd -P)
mode=''
shard=''
base=''
baseline=''
provider="${PROVIDER:-github}"
full='false'
select_cmd='node --run test:select --'
unit_cmd='node --run test:unit --'
reports='test-reports'
out=''
sha=''
chain='0'

usage() {
  cat <<'EOF'
bash .github/scripts/unit-shard.sh <map-key|run|stage> [flags]

  map-key  --shard N [--sha SHA] [--provider github|circleci] [--root DIR]
  run      --shard N [--base SHA] [--baseline DIR] [--full true] [--root DIR]
           [--select "CMD ..."] [--unit "CMD ..."] [--reports DIR]
  stage    --shard N --sha SHA --out DIR [--chain N] [--root DIR]

--select names the command that prints the selection JSON, already ending at its own argument separator (default
`node --run test:select --`); `--json --base <base>` is appended to it. --unit is the same for the suite (default
`node --run test:unit --`), and the shard flags are appended to that.
EOF
}

# The value of `--flag value`; a flag with nothing after it is a usage error, never a silent default.
take() {
  if [[ -z ${2:-} ]]; then
    printf 'unit-shard: `%s` needs a value\n\n%s\n' "$1" "$(usage)" >&2
    exit 2
  fi
  printf '%s' "$2"
}

while [[ $# -gt 0 ]]; do
  case $1 in
    map-key | run | stage)
      mode=$1
      shift
      ;;
    --shard) shard=$(take "$1" "${2:-}") ; shift 2 ;;
    --shard=*) shard=${1#*=} ; shift ;;
    # An empty `--base` is the honest answer a push payload without a previous tip gives (`github.event.before` is
    # empty on a new branch), so it runs the whole shard instead of stopping on a usage error.
    --base)
      [[ $# -ge 2 ]] || take "$1"
      base=$2
      shift 2
      ;;
    --base=*) base=${1#*=} ; shift ;;
    --baseline) baseline=$(take "$1" "${2:-}") ; shift 2 ;;
    --baseline=*) baseline=${1#*=} ; shift ;;
    --full) full=$(take "$1" "${2:-}") ; shift 2 ;;
    --full=*) full=${1#*=} ; shift ;;
    --provider) provider=$(take "$1" "${2:-}") ; shift 2 ;;
    --provider=*) provider=${1#*=} ; shift ;;
    --select) select_cmd=$(take "$1" "${2:-}") ; shift 2 ;;
    --select=*) select_cmd=${1#*=} ; shift ;;
    --unit) unit_cmd=$(take "$1" "${2:-}") ; shift 2 ;;
    --unit=*) unit_cmd=${1#*=} ; shift ;;
    --reports) reports=$(take "$1" "${2:-}") ; shift 2 ;;
    --reports=*) reports=${1#*=} ; shift ;;
    --root) root=$(take "$1" "${2:-}") ; shift 2 ;;
    --root=*) root=${1#*=} ; shift ;;
    --sha) sha=$(take "$1" "${2:-}") ; shift 2 ;;
    --sha=*) sha=${1#*=} ; shift ;;
    --out) out=$(take "$1" "${2:-}") ; shift 2 ;;
    --out=*) out=${1#*=} ; shift ;;
    --chain) chain=$(take "$1" "${2:-}") ; shift 2 ;;
    --chain=*) chain=${1#*=} ; shift ;;
    --help | -h)
      usage
      exit 0
      ;;
    *)
      printf 'unit-shard: unknown argument `%s`\n\n%s\n' "$1" "$(usage)" >&2
      exit 2
      ;;
  esac
done

if [[ -z $mode ]]; then
  usage >&2
  exit 2
fi

platform() {
  printf '%s-%s' "$(uname -s | tr '[:upper:]' '[:lower:]')" "$(uname -m)"
}

# Git is on every runner here (the workspace tests drive it), so its blob hash is the one content hash available without
# another tool: any edit to the lockfile moves the key, and no two lockfiles share one.
lockfile_hash() {
  git -C "$root" hash-object pnpm-lock.yaml
}

# `schema.provider-platform.lockfile.sha.shard`: every part is pinned, so a lookup never crosses an epoch, a platform, a
# lockfile, a commit or a shard. Nothing is restored by prefix.
map_key() {
  if [[ -z ${sha:-${base:-}} ]]; then
    printf 'unit-shard: map-key needs --sha\n' >&2
    exit 2
  fi
  printf '%s.%s-%s.%s.%s.%s\n' "$SCHEMA" "$provider" "$(platform)" "$(lockfile_hash)" "${sha:-$base}" "$shard"
}

# The reason one restored shard entry cannot be used, empty when it can: a manifest names its own epoch, provider,
# platform, lockfile, commit and shard, so an entry restored from another of those is refused here instead of selecting
# files for a test run it does not describe.
entry_problem() {
  local dir=$1 want=$2
  if [[ ! -d $dir ]]; then
    printf 'missing'
    return
  fi
  node -e '
    const fs = require("node:fs")
    const [dir, schema, provider, platform, lockfile, sha, shard] = process.argv.slice(1)
    const unreadable = message => {
      console.log(message)
      process.exit(0)
    }
    let manifest
    try {
      manifest = JSON.parse(fs.readFileSync(`${dir}/manifest.json`, "utf8"))
    } catch {
      unreadable("no readable manifest.json")
    }
    const wanted = { schema, provider, platform, lockfile, sha, shard: Number(shard) }
    for (const [field, value] of Object.entries(wanted)) {
      // A run that names no base still reads an entry, but only one whose epoch, platform and lockfile agree.
      if (field === "sha" && value === "") continue
      if (manifest[field] !== value) unreadable(`${field} is ${String(manifest[field])}, not ${String(value)}`)
    }
    if (!Array.isArray(manifest.records) || manifest.records.length === 0) unreadable("it names no record")
    for (const record of manifest.records) {
      if (!fs.existsSync(`${dir}/records/${record}/dependencies.json`)) unreadable(`record ${String(record)} is absent`)
    }
  ' "$dir" "$SCHEMA" "$provider" "$(platform)" "$(lockfile_hash)" "${base:-}" "$want"
}

# Install all three restored entries, or name why this run cannot use the baseline. The directories stay distinct:
# `recordedFiles` reads every record under the cache and folds them, which is the union the three shards recorded between
# them, and no verdict is folded anywhere.
install_baseline() {
  local n dir problem
  for ((n = 1; n <= SHARDS; n++)); do
    dir="$baseline/shard-$n"
    problem=$(entry_problem "$dir" "$n")
    if [[ -n $problem ]]; then
      printf 'shard %s/%s: %s' "$n" "$SHARDS" "$problem"
      return
    fi
  done
  mkdir -p "$root/node_modules/.vitest/vitest"
  local record
  for ((n = 1; n <= SHARDS; n++)); do
    # Every shard names its record after the same cache hash, so each one is installed under its own namespace: the
    # three stay distinct files, and a later run's record never overwrites an unchanged shard's.
    for record in "$baseline/shard-$n/records"/*; do
      cp -R "$record" "$root/node_modules/.vitest/vitest/unit-map-shard-$n-$(basename "$record")"
    done
  done
  printf ''
}

# Decode the selector's answer before anything uses it: one tab-separated line naming the mode, its reason and its
# detail, and the selected files NUL-separated in a second file, so a path can never be read as a flag or a word split.
# An answer this cannot vouch for is a full shard, never an empty selection: the two are the same silence to Bash, and
# only one of them is safe.
decode() {
  node -e '
    const fs = require("node:fs")
    const [answer, files] = process.argv.slice(1)
    const reasons = ["toolchain", "added", "deleted", "no-record"]
    const full = (reason, detail = "") => {
      fs.writeFileSync(files, "")
      console.log(`full\t${reason}\t${detail}`)
      process.exit(0)
    }
    let selection
    try {
      selection = JSON.parse(fs.readFileSync(answer, "utf8"))
    } catch {
      full("invalid-json")
    }
    if (selection === null || typeof selection !== "object" || typeof selection._tag !== "string") full("unexpected-shape")
    if (selection._tag === "Full") {
      if (!reasons.includes(selection.reason)) full("unexpected-shape")
      const paths = Array.isArray(selection.paths) ? selection.paths.filter(path => typeof path === "string") : []
      full(selection.reason, paths.join(", "))
    }
    if (selection._tag !== "Selected" || !Array.isArray(selection.files)) full("unexpected-shape")
    const named = selection.files.filter(file => typeof file === "string" && file !== "")
    // An absolute path, or one that climbs out with `..`, names a file outside this checkout: refuse the record rather
    // than run a test the selector did not mean.
    const foreign = named.filter(file => file.startsWith("/") || file.split("/").includes(".."))
    if (foreign.length > 0) full("foreign-path", foreign.join(", "))
    fs.writeFileSync(files, named.map(file => `${file}\0`).join(""))
    console.log(`select\t\t${named.length}`)
  ' "$1" "$2"
}

# The one sentence a reader needs for why the whole shard runs, in the user's words.
fallback() {
  case $1 in
    full-ci) printf 'this run asked for every test: `[full-ci]`, a schedule or a full dispatch' ;;
    no-base) printf 'this run names no base commit to read the change from' ;;
    unknown-base) printf 'the base commit %s is not in this checkout (a new ref, a rewritten history or a shallow clone)' "$base" ;;
    select-error) printf '`%s` could not answer: %s' "$select_cmd" "$2" ;;
    invalid-json) printf '`%s` printed no answer a JSON reader accepts' "$select_cmd" ;;
    unexpected-shape) printf '`%s` printed an answer this epoch does not describe' "$select_cmd" ;;
    foreign-path) printf 'a record named a path outside this checkout (%s)' "$2" ;;
    baseline) printf 'the baseline at %s is unusable: %s, so this shard runs whole' "$base" "$2" ;;
    toolchain) printf '%s decides which files run, so no record can carry it' "$2" ;;
    added) printf '%s is new, and no record can name a test file that loaded it' "$2" ;;
    deleted) printf '%s is gone, and every record that read it describes a tree that no longer exists' "$2" ;;
    no-record) printf 'this checkout carries no Vitest record (node_modules/.vitest), so nothing can answer for it' ;;
    *) printf '%s' "$1" ;;
  esac
}

run() {
  local reason='' detail=''
  if [[ $full == 'true' ]]; then
    reason='full-ci'
  elif [[ -z ${base//[[:space:]]/} ]]; then
    reason='no-base'
  elif ! git -C "$root" cat-file -e "$base^{commit}" 2>/dev/null; then
    reason='unknown-base'
  elif [[ -n $baseline ]]; then
    detail=$(install_baseline)
    if [[ -n $detail ]]; then
      reason='baseline'
    fi
  fi

  local answer='' files='' selection='full'
  local -a selected=()
  if [[ -z $reason ]]; then
    answer=$(mktemp)
    files=$(mktemp)
    # The command line comes from the workflow (or `--select`), split on whitespace only: no `eval`, and no globbing
    # over a changed path.
    local -a select=()
    read -r -a select <<<"$select_cmd"
    local code=0
    # The selector's exit code is read here, so a failure becomes this shard's full run instead of the job's failure:
    # a selection tool that cannot answer must never be able to skip a test.
    "${select[@]}" --json --base "$base" >"$answer" 2>"$answer.err" || code=$?
    if [[ $code -ne 0 ]]; then
      reason='select-error'
      detail=$(grep -m1 -o 'Error.*' "$answer.err" || head -c 300 "$answer.err")
      detail=$(printf '%s' "$detail" | tr '\n' ' ')
    else
      local decoded reason_out detail_out
      decoded=$(decode "$answer" "$files")
      IFS=$'\t' read -r selection reason_out detail_out <<<"$decoded"
      if [[ $selection == 'select' ]]; then
        # One NUL-separated entry at a time: this script also runs on a dev machine, where `bash` is still 3.2 and has
        # no `mapfile`.
        while IFS= read -r -d '' file; do selected+=("$file"); done <"$files"
      else
        reason=$reason_out
        detail=$detail_out
      fi
    fi
    rm -f "$answer" "$answer.err" "$files"
  fi

  mkdir -p "$reports"
  local -a unit=()
  read -r -a unit <<<"$unit_cmd"
  local -a args=()
  if [[ $selection == 'select' ]]; then
    if [[ ${#selected[@]} -eq 0 ]]; then
      # Named, not silent: a shard that skipped must be distinguishable in the log from one that died before running.
      printf 'unit shard %s/%s: nothing to run — the selection at %s named no unit test file\n' "$shard" "$SHARDS" "$base"
      return 0
    fi
    args=("${selected[@]}")
    printf 'unit shard %s/%s: %s selected unit test file(s) from the baseline at %s\n' "$shard" "$SHARDS" "${#selected[@]}" "$base"
  else
    printf 'unit shard %s/%s: the whole shard — %s\n' "$shard" "$SHARDS" "$(fallback "$reason" "$detail")"
  fi
  set -o pipefail
  # A full shard has no selected path, and `${args[@]}` on an empty array is an unbound variable to bash 3.2 under
  # `set -u`: the guarded form expands to nothing there and to one argv entry per path elsewhere.
  "${unit[@]}" ${args[@]+"${args[@]}"} --shard="$shard/$SHARDS" --passWithNoTests --maxWorkers=2 --bail=1 \
    --reporter=default --reporter=junit --outputFile.junit="$reports/unit-$shard.xml" 2>&1 | tee "$reports/unit-$shard.log"
}

# What `actions/cache/save` publishes for this shard: the record directories this run knows (the three restored shards
# and this run's own, each under its own name) and the manifest naming them. Never the Vite transform or results cache:
# no verdict travels through the cache, and one record is small.
stage() {
  if [[ -z $sha || -z $out ]]; then
    printf 'unit-shard: stage needs --sha and --out\n' >&2
    exit 2
  fi
  local names=() dir
  mkdir -p "$out/records"
  for dir in "$root/node_modules/.vitest/vitest"/*; do
    [[ -f "$dir/dependencies.json" ]] || continue
    mkdir -p "$out/records/$(basename "$dir")"
    cp "$dir/dependencies.json" "$out/records/$(basename "$dir")/dependencies.json"
    names+=("$(basename "$dir")")
  done
  if [[ ${#names[@]} -eq 0 ]]; then
    printf 'unit-shard: this run recorded no Vitest dependencies, so it publishes no baseline\n' >&2
    exit 1
  fi
  node -e '
    const fs = require("node:fs")
    const [file, schema, provider, platform, lockfile, sha, shard, chain, ...records] = process.argv.slice(1)
    const manifest = { schema, provider, platform, lockfile, sha, shard: Number(shard), chain: Number(chain), records }
    fs.writeFileSync(file, `${JSON.stringify(manifest, null, 2)}\n`)
  ' "$out/manifest.json" "$SCHEMA" "$provider" "$(platform)" "$(lockfile_hash)" "$sha" "$shard" "$chain" "${names[@]}"
  map_key
}

case $mode in
  map-key) map_key ;;
  run) run ;;
  stage) stage ;;
esac
