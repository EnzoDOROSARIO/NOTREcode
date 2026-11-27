#!/usr/bin/env bash
# Start the Secret Service the CI job tests against, and prove the session bus owns it before the test runs.
#
# `gnome-keyring-daemon --daemonize` detaches from this shell, `--unlock` unlocks the login collection it creates (without
# it the collection is locked and nothing unlocks it), and `--components=secrets` is what makes the daemon own
# `org.freedesktop.secrets`. Without this check any of those failing surfaces as a puzzling `unsupported` from the test's
# own probe, so the wait below fails with the reason instead.
#
# Two calls, because `--login` is the PAM start phase and only that: it writes the login keyring's password, unlocks it and
# exits, without owning `org.freedesktop.secrets`. A session daemon alone (`--daemonize --unlock`) does own the name but
# leaves the login collection locked when no keyring exists yet, so every secret-tool call fails and the test sees an
# unusable keyring. Measured against gnome-keyring 50 on Linux: the pair owns the name and reads and writes a secret; the
# `--login` call alone leaves the name unowned after ten seconds (the journal's "no process owns org.freedesktop.secrets"
# next to a command that exited 0); the daemon alone leaves the collection locked.
#
# Run inside a session bus; the workflow's step does `dbus-run-session -- bash .github/scripts/secret-service-keyring.sh`.
set -euo pipefail

bus_has_owner() {
  # `gdbus` ships with glib (a dependency of the keyring); fall back to `busctl` from systemd when it is absent.
  if command -v gdbus >/dev/null 2>&1; then
    gdbus call --session \
      --dest org.freedesktop.DBus \
      --object-path /org/freedesktop/DBus \
      --method org.freedesktop.DBus.NameHasOwner org.freedesktop.secrets 2>/dev/null | grep -q true
    return
  fi
  busctl --user list --no-pager 2>/dev/null | grep -q org.freedesktop.secrets
}

# The PAM start phase first: it creates the login keyring with this password (and unlocks it), which is what a later
# unlock needs. Then the session daemon, which owns `org.freedesktop.secrets` and unlocks that same collection.
printf %s maocode-ci | gnome-keyring-daemon --login --unlock --components=secrets >/dev/null
printf %s maocode-ci | gnome-keyring-daemon --daemonize --unlock --components=secrets >/dev/null

# Ten seconds: a daemon that will answer registers in well under one, a slow image in a few.
for _ in $(seq 1 50); do
  if bus_has_owner; then
    exit 0
  fi
  sleep 0.2
done

echo 'no process owns org.freedesktop.secrets on this session bus: the image cannot provide a Secret Service' >&2
exit 1
