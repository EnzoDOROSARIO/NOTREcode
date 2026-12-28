#!/bin/sh
# ask-clean.sh <provider/model> <prompt-file> [extra-config.json]
# One opencode run with no user rules, skills, plugins, project or Claude files, and no tools.
# Why each group of protections is here (shown against a fake provider on 28 December 2026, OpenCode 2.6.6):
# - Empty HOME and XDG folders: opencode reads the user's global rules and skills from them. An empty XDG_CONFIG_HOME
#   alone was not enough, so HOME is empty too and the caller's own variables never reach opencode (env -i below).
# - OPENCODE_DISABLE_PROJECT_CONFIG, OPENCODE_DISABLE_CLAUDE_CODE: no project config, no CLAUDE.md or .claude files.
# - The neutral working folder (a new folder under /tmp): no repository and no AGENTS.md is read beside the question.
# - permission "deny" in OPENCODE_CONFIG_CONTENT: every tool is denied, so the model cannot read a file outside the folder.
# - --standalone: the run does not attach to a running opencode server (the check's control run does not pass it).
# Check again after an OpenCode update: node packs/notrecode-skills/skills/ask-council/check-ask-clean.ts
set -u
[ $# -ge 2 ] || { echo "usage: ask-clean.sh <provider/model> <prompt-file> [extra-config.json]" >&2; exit 2; }
MODEL=$1; EXTRA=${3-}
[ -r "$2" ] || { echo "ask-clean.sh: cannot read prompt file: $2" >&2; exit 2; }
[ -z "$EXTRA" ] || [ -r "$EXTRA" ] || { echo "ask-clean.sh: cannot read extra config: $EXTRA" >&2; exit 2; }
OPENCODE=${OPENCODE_BIN:-$(command -v opencode)}
[ -n "$OPENCODE" ] || { echo "ask-clean.sh: opencode not found; put it on PATH or set OPENCODE_BIN" >&2; exit 2; }
MESSAGE=$(cat -- "$2") || exit 2
ROOT=$(mktemp -d /tmp/q.XXXXXX) || exit 1
# The real path: on macOS /tmp is a link, and the working folder must lie inside the folder the other paths name.
ROOT=$(cd "$ROOT" && pwd -P) || exit 1
CHILD=""
trap 'rm -rf "$ROOT"' EXIT
trap '[ -n "$CHILD" ] && kill "$CHILD" && wait "$CHILD"; exit 130' INT
trap '[ -n "$CHILD" ] && kill "$CHILD" && wait "$CHILD"; exit 143' TERM
mkdir -p "$ROOT/home" "$ROOT/cfg/opencode" "$ROOT/data" "$ROOT/state" "$ROOT/cache" "$ROOT/tmp" "$ROOT/work" || exit 1
[ -z "$EXTRA" ] || cp -- "$EXTRA" "$ROOT/cfg/opencode/opencode.json" || exit 1
cd "$ROOT/work" || exit 1
env -i PATH="$PATH" HOME="$ROOT/home" XDG_CONFIG_HOME="$ROOT/cfg" XDG_DATA_HOME="$ROOT/data" \
  XDG_STATE_HOME="$ROOT/state" XDG_CACHE_HOME="$ROOT/cache" TMPDIR="$ROOT/tmp" \
  OPENCODE_DISABLE_MODELS_FETCH=1 OPENCODE_DISABLE_AUTOUPDATE=1 OPENCODE_DISABLE_CLAUDE_CODE=1 \
  OPENCODE_DISABLE_PROJECT_CONFIG=1 \
  OPENCODE_CONFIG_CONTENT='{"$schema":"https://opencode.ai/config.json","permission":"deny"}' \
  "$OPENCODE" --standalone run --title "clean run" -m "$MODEL" "$MESSAGE" &
CHILD=$!
wait "$CHILD"
