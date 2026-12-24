# shellcheck shell=bash
# warm-lander.sh: sourced by the stubs that run a whole fake gate, so a gate's cost is the lander's own work.
#   warm_lander_start <dir>   one Node process answers the gate's own Node commands of this stub (warm-lander.ts): the
#                             test's own when it serves them, else one started here
#   warm_lander <file> <arg>  the call, in a shell of its own: a fresh start's arguments, folder, environment, output and
#                             exit code; a file it does not serve, another checkout's, or no process: a real Node start
#                             WARM_LANDER_FRESH=<pattern> names commands that always start Node
#   fake_command <bin> <name> puts <name> on the stub's PATH; its text, read here from stdin, is sourced when it runs
#   fake_timeout <bin> <file> puts land-git.sh's own `timeout` there, on a host without GNU's
#   warm_pause                a stub's own poll waits with it
#   lander_quick              in the gate's shell, after land-git.sh: those commands go to that process, and the
#                             one-second polls ask ten times a second, and no step lowers its priority; with
#                             LANDER_POLLS=<path> each poll notes itself
#                             as <path>.<function>, so a stub can wait until the gate waits
# A process started here ends when this stub does, however it ends: it reads fd 9, which only the stub holds. Start a gate with `9>&-`.
# A landing gate runs these stubs too, and what it exports for its own run is not their fake gate's: above its load limit
# the m1 gate's SHARD_LOCAL_MAX_WORKERS=4 answered a check that no cap was set (2026-12-23). stub-parts.ts plants such values.
# Only the stub's own first load drops them: a gate's shell loads this file again, after its script set its own.
if [ -z "${WARM_LANDER_TEST:-}" ]; then
  for v in $(compgen -e); do case $v in LAND_* | LANDER_* | LANDQ_* | SHARD_* | RERUN_*) unset "$v" ;; esac; done; unset v
fi
export WARM_LANDER_TEST; WARM_LANDER_TEST=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)

warm_lander_start() {
  export WARM_LANDER_DIR=$1 WARM_LANDER_PORT
  mkdir -p "$1" && mkfifo "$1/port" || return 1
  # The test that runs this stub answers already (stub-parts.ts).
  [ -z "${WARM_LANDER_SERVED:-}" ] || { WARM_LANDER_PORT=$WARM_LANDER_SERVED; return 0; }
  exec 9> >(exec node "$WARM_LANDER_TEST/warm-lander.ts" >"$1/port")
  read -r WARM_LANDER_PORT <"$1/port"
}

# warm_file <file>: true for this checkout's own copy of a file the process serves
warm_file() {
  case ${1##*/} in
    lander-main.ts) [ "$1" -ef "$WARM_LANDER_TEST/../../../plugins/integration-queue/src/lander-main.ts" ] ;;
    orphan-sweep.ts | setup-lander.ts | static-diff-main.ts | verdict-notes.ts) [ "$1" -ef "$WARM_LANDER_TEST/../${1##*/}" ] ;;
    rerun-alone.ts) [ "$1" -ef "$WARM_LANDER_TEST/../../land-shard/rerun-alone.ts" ] ;;
    *) return 1 ;;
  esac
}

# fresh_start <command>: true for a command WARM_LANDER_FRESH names (a pattern), and notes it as <command>.fresh
fresh_start() { case "$1" in "") return 1 ;; ${WARM_LANDER_FRESH:-}) : >"$WARM_LANDER_DIR/$1.fresh" ;; *) return 1 ;; esac; }

warm_lander() {
  local file=$1 id code limit=${WARM_LANDER_LIMIT:-} began=$SECONDS; shift
  if [ -z "${WARM_LANDER_PORT:-}" ] || ! warm_file "$file" || fresh_start "${1:-}" || ! { exec 8<>"/dev/tcp/127.0.0.1/$WARM_LANDER_PORT"; } 2>/dev/null; then
    [ -z "$limit" ] || exec timeout "$limit" "$REAL_NODE" "$file" "$@"
    exec "$REAL_NODE" "$file" "$@"
  fi
  { printf '%s\0' "$#" "$WARM_LANDER_DIR" "$PWD" "$file" "$@"; env -0; printf '\0'; } >&8
  # This shell ends here with 124, as `timeout` does: that closes the connection, which ends the program too. Bash 3.2
  # answers a time that ran out like a closed connection.
  read -r ${limit:+-t "$limit"} id code <&8 || { [ -z "$limit" ] || [ $((SECONDS - began)) -lt "$limit" ] || exit 124; echo "warm-lander: no answer for $*" >&2; exit 70; }
  [ ! -s "$WARM_LANDER_DIR/$id.err" ] || cat "$WARM_LANDER_DIR/$id.err" >&2
  [ ! -s "$WARM_LANDER_DIR/$id.out" ] || cat "$WARM_LANDER_DIR/$id.out"
  exit "$code"
}

# warm_pause: a tenth of a second without starting a process, for a poll: nothing writes to the port's fifo again.
warm_pause() { if [ -p "$WARM_LANDER_DIR/port" ] && [ "${BASH_VERSINFO[0]}" -ge 4 ]; then read -rt 0.1 <>"$WARM_LANDER_DIR/port"; return 0; else command sleep 0.1; fi; }

# macOS scans every executable it has not seen before it starts it: 0.3 s each on the m1 lander, one at a time for the
# whole machine, against 0.03 s for one it knows. So every fake is one committed file under another name.
fake_command() { ln -sf "$WARM_LANDER_TEST/fake-command.sh" "$1/$2"; cat >"$1/$2.fake"; }

# fake_timeout <bin> <land-git.sh>: on a host without GNU timeout, land-git.sh writes its own, one new executable a gate.
# The same text, handed to perl as a file, is not one.
fake_timeout() {
  ! command -v timeout >/dev/null || return 0
  sed -n "/<<'PERL'/,/^PERL\$/p" "$2" | sed '1d;$d' >"$1/timeout.pl"
  [ -s "$1/timeout.pl" ] || { echo "warm-lander: no timeout script in $2" >&2; return 1; }
  fake_command "$1" timeout <<<'exec /usr/bin/perl "$0.pl" "$@"'
}

lander_quick() {
  node() { if warm_file "$1"; then (warm_lander "$@"); else command node "$@"; fi; }
  # A time limit starts a program, so it cannot hold a shell function: the call keeps the limit itself (whole seconds).
  timeout() { if [ "$2" = node ] && [ -n "${WARM_LANDER_PORT:-}" ] && warm_file "$3"; then local WARM_LANDER_LIMIT=$1; shift; "$@"; else command timeout "$@"; fi; }
  # A fake step does no work to put behind others: at the lowest priority it waited seconds for a busy host's next turn.
  # The real priority is static-nice-stub.sh's claim, which does not use this file.
  renice() { :; }
  # Only a poll is shortened, by the function that waits: the grace between a TERM and a KILL keeps its length.
  sleep() { case "${FUNCNAME[1]}" in triage | known_reds_wait | fast_wait) [ -z "${LANDER_POLLS:-}" ] || : >"$LANDER_POLLS.${FUNCNAME[1]}"; warm_pause ;; *) command sleep "$@" ;; esac; }
}
