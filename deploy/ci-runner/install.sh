#!/usr/bin/env bash
set -euo pipefail

repo=astahmer/notrecode
version=2.338.2
sha256=baebf204307bac6193480852732f0aba2ae97b6c5597c244f4d5558390147c40
runner_user=notrecode-ci
runner_root=/opt/notrecode-ci-runner
archive=actions-runner-linux-x64-$version.tar.gz

case "${1:---help}" in
  --help)
    printf 'Run in a fresh, disposable Ubuntu 24.04 x86_64 guest on the Linux VPS.\n'
    printf 'On a trusted admin machine, copy and run this command to get a short-lived registration token:\n\n'
    printf '  gh api --method POST repos/%s/actions/runners/registration-token --jq .token\n\n' "$repo"
    printf 'Then run: sudo bash deploy/ci-runner/install.sh --install\n'
    printf 'Install Git, curl, Node.js 24/npm, and Python 3 in the guest before running --install.\n'
    printf 'Paste the token at the hidden prompt. The runner takes one job; re-create the guest for another.\n'
    exit 0
    ;;
  --install) ;;
  *) printf 'Unknown option. Run with --help.\n' >&2; exit 2 ;;
esac

if [[ $EUID != 0 ]]; then
  printf 'Run with sudo in the disposable guest; see --help.\n' >&2
  exit 1
fi
# shellcheck disable=SC1091
source /etc/os-release
if [[ $ID != ubuntu || $VERSION_ID != 24.04 || $(uname -m) != x86_64 ]]; then
  printf 'Use a disposable Ubuntu 24.04 x86_64 guest on the Linux VPS. Do not run on the host.\n' >&2
  exit 1
fi
if [[ -e $runner_root || -L $runner_root ]] || id "$runner_user" &>/dev/null; then
  printf 'Runner directory or account already exists. Use a fresh guest.\n' >&2
  exit 1
fi

for dependency in git curl npx python3; do
  if ! command -v "$dependency" >/dev/null; then
    printf 'Missing %s. Install the prerequisites listed in --help.\n' "$dependency" >&2
    exit 1
  fi
done

work=$(mktemp -d)
trap 'rm -f -- "$work/$archive"; rmdir -- "$work"' EXIT
curl --fail --silent --show-error --location \
  --output "$work/$archive" "https://github.com/actions/runner/releases/download/v$version/$archive"
printf '%s  %s\n' "$sha256" "$work/$archive" | sha256sum --check --status

useradd --system --user-group --create-home --shell /usr/sbin/nologin "$runner_user"
install -d -m 0750 "$runner_root"
tar -xzf "$work/$archive" --no-same-owner -C "$runner_root"
cd "$runner_root"
./bin/installdependencies.sh
apt-get update
apt-get install -y build-essential libsecret-tools gnome-keyring dbus-x11
# Keep the runner user off sudo: install the project's Chromium system dependencies as root, not in the job.
npx --yes playwright@1.65.1 install-deps chromium
chown -R "$runner_user:$runner_user" "$runner_root"

printf 'Registration token from the command printed by --help: ' >&2
if ! IFS= read -rs token || [[ -z $token ]]; then
  printf '\nRegistration token required. Run with --help for the command.\n' >&2
  exit 1
fi
printf '\n' >&2

# The official runner accepts the token through its input environment and removes it after reading it.
ACTIONS_RUNNER_INPUT_TOKEN="$token" runuser -u "$runner_user" -- ./config.sh \
  --unattended --url "https://github.com/$repo" --name "notrecode-ci-$(hostname)" \
  --work _work --ephemeral --labels notrecode-ci
unset token
./svc.sh install "$runner_user"
./svc.sh start
printf 'Runner started. It handles one job and deregisters; destroy the guest after the job.\n'
