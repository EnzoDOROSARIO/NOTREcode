#!/bin/sh
# Installs the `notre` release binary for this platform and opens the web UI's setup page. One line, no sudo, POSIX sh:
#
#   curl -fsSL https://pub-03b1bc87d4bf4953be2823797a4755e0.r2.dev/cli/install.sh | sh
#
# What it does, in order: reads `cli/latest.txt` for the newest version, picks this machine's asset
# (`darwin-arm64`, `darwin-x64`, `linux-x64`, `linux-arm64`), verifies it against that version's `SHA256SUMS` and
# refuses on a mismatch, then installs it to `$NOTRE_INSTALL_DIR` (default `~/.local/bin`), replacing an existing `notre`
# in place. Re-running is the update path. It never writes outside that directory, never uses sudo, and never edits a
# shell profile: when the directory is not on `PATH` it prints the line to add, for the shell in `$SHELL`.
#
# The release workflow publishes this file as `cli/install.sh` and `cli/<version>/install.sh`
# (.github/workflows/release-cli.yml), beside the assets it installs.
#
# Environment:
#   NOTRE_INSTALL_DIR        where `notre` goes, an absolute path or one starting with `~` (default `~/.local/bin`)
#   NOTRE_RELEASE_BASE_URL   the release root, no version directory (default the public mirror above)
#   NOTRE_RELEASE_VERSION    install this version instead of reading `latest.txt` (`0.0.1` or `cli-v0.0.1`)
#   NOTRE_NO_SETUP=1         do not start `notre setup --web`; print it as the next command (also `--no-setup`)
#   NOTRE_SETUP=1            start it even when stdout is not a terminal (also `--setup`)
#   CI                     set: treated as non-interactive, like `--no-setup`
#
# A machine with no `notre` and no release binary for its platform can run from a checkout instead:
#   pnpm install && node apps/cli/src/main.ts setup --web

set -eu

program=notre
default_base_url=https://pub-03b1bc87d4bf4953be2823797a4755e0.r2.dev

usage() {
  cat <<'EOF'
Installs notre for this platform, verifies it against the release SHA256SUMS and opens the web UI's setup page.

  curl -fsSL <release-root>/cli/install.sh | sh

Options:
  --dir <path>        install into <path> instead of $NOTRE_INSTALL_DIR or ~/.local/bin
  --version <version> install <version> instead of the newest one (`latest.txt`)
  --base-url <url>    read the release from <url> instead of the public mirror
  --no-setup          do not start `notre setup --web`; print it as the next command
  --setup             start it even when stdout is not a terminal
  --help              this message

Re-running updates the binary in place. macOS arm64 and x64, Linux x64 and arm64 are covered; Windows has its own
one-liner, in PowerShell: irm <release-root>/cli/install.ps1 | iex
EOF
}

die() {
  printf 'notre installer: %s\n' "$*" >&2
  exit 1
}

note() {
  printf '%s\n' "$*"
}

install_dir=${NOTRE_INSTALL_DIR:-}
base_url=${NOTRE_RELEASE_BASE_URL:-$default_base_url}
version=${NOTRE_RELEASE_VERSION:-}
skip_setup=${NOTRE_NO_SETUP:-}
start_setup=${NOTRE_SETUP:-}

while [ $# -gt 0 ]; do
  case $1 in
    --help | -h)
      usage
      exit 0
      ;;
    --no-setup)
      skip_setup=1
      ;;
    --setup)
      start_setup=1
      ;;
    --dir)
      [ $# -ge 2 ] || die "--dir needs a value"
      install_dir=$2
      shift
      ;;
    --dir=*)
      install_dir=${1#*=}
      ;;
    --version)
      [ $# -ge 2 ] || die "--version needs a value"
      version=$2
      shift
      ;;
    --version=*)
      version=${1#*=}
      ;;
    --base-url)
      [ $# -ge 2 ] || die "--base-url needs a value"
      base_url=$2
      shift
      ;;
    --base-url=*)
      base_url=${1#*=}
      ;;
    *)
      die "unknown option $1 (--help lists them)"
      ;;
  esac
  shift
done

# The asset `apps/cli/build.ts --targets` builds and the release workflow uploads. `uname -m` says `arm64` on macOS and
# `aarch64` on most Linux distributions; both name the same asset.
case "$(uname -s)-$(uname -m)" in
  Darwin-arm64)
    target=darwin-arm64
    ;;
  Darwin-x86_64)
    target=darwin-x64
    ;;
  Linux-x86_64 | Linux-amd64)
    target=linux-x64
    ;;
  Linux-aarch64 | Linux-arm64)
    target=linux-arm64
    ;;
  MINGW* | MSYS* | CYGWIN*)
    # Git Bash on Windows: the Windows binary has its own installer, which puts notre.exe on the user PATH.
    die "this is Windows: install the Windows binary from PowerShell instead: irm ${base_url%/}/cli/install.ps1 | iex"
    ;;
  *)
    die "no release binary for $(uname -s)-$(uname -m): macOS arm64, Intel Mac, Linux x64 and Linux arm64 are covered. Run from a checkout instead: pnpm install && node apps/cli/src/main.ts setup --web"
    ;;
esac

asset=$program-$target
sums_name=notre-$target

command -v curl >/dev/null 2>&1 ||
  die "curl is required to download the release; install it, or download $asset and SHA256SUMS by hand"
command -v shasum >/dev/null 2>&1 || command -v sha256sum >/dev/null 2>&1 || command -v openssl >/dev/null 2>&1 ||
  die "no sha256 tool (shasum, sha256sum or openssl): refusing to install a binary this machine cannot verify"

# `~/…` is the one expansion worth doing; anything else stays as written so a typo is a clear error rather than a
# directory created somewhere unexpected.
case $install_dir in
  '')
    install_dir=$HOME/.local/bin
    ;;
  '~')
    install_dir=$HOME
    ;;
  */*)
    if [ "${install_dir%%/*}" = '~' ]; then
      install_dir=$HOME/${install_dir#*/}
    fi
    ;;
esac

release_url=
if [ -n "$version" ]; then
  release_url=${base_url%/}/cli/${version#cli-v}/
else
  latest_url=${base_url%/}/cli/latest.txt
  release_url=$(curl -fsSL --retry 2 "$latest_url") ||
    die "cannot read $latest_url: check the network and any proxy settings, or pass --version with --base-url"
  [ -n "$release_url" ] || die "$latest_url is empty: pass --version to name a release directory"
fi
release_url=${release_url%/}/
version_label=${release_url%/}
version_label=${version_label##*/}

note "installing notre $version_label ($target) into $install_dir"

sums=$(curl -fsSL --retry 2 "${release_url}SHA256SUMS") ||
  die "cannot read ${release_url}SHA256SUMS: the release is incomplete, so nothing is installed without a checksum"
expected=$(printf '%s\n' "$sums" | awk -v name="$sums_name" '$2 == name || $2 == "*" name { print $1; exit }')
case $expected in
  '')
    die "SHA256SUMS does not list $sums_name: the release is incomplete, or --base-url points at the wrong directory"
    ;;
  *[!0-9a-f]*)
    die "SHA256SUMS lists $sums_name with a hash that is not lowercase hex: the release is broken, so nothing is installed"
    ;;
esac
[ ${#expected} -eq 64 ] || die "SHA256SUMS lists $sums_name with a hash that is not 64 hex characters: the release is broken"

hash_of() {
  if command -v shasum >/dev/null 2>&1; then
    shasum -a 256 "$1" | cut -d' ' -f1
  elif command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | cut -d' ' -f1
  else
    openssl dgst -sha256 "$1" | sed 's/^.*= //'
  fi
}

mkdir -p "$install_dir" ||
  die "cannot create $install_dir: set NOTRE_INSTALL_DIR to a directory you own; this installer never uses sudo"
[ -d "$install_dir" ] || die "$install_dir is not a directory"
[ -w "$install_dir" ] ||
  die "$install_dir is not writable: set NOTRE_INSTALL_DIR to a writable directory you own; this installer never uses sudo"

installed=$install_dir/$program
current=
if [ -f "$installed" ]; then
  current=$(hash_of "$installed" 2>/dev/null) || current=
fi

if [ "$current" = "$expected" ]; then
  note "$program $version_label is already installed at $installed and matches SHA256SUMS: nothing to download"
else
  # Same directory, so the rename below is atomic: a running `notre` keeps its old inode, and a failed download leaves the
  # previous binary alone.
  staged=$(mktemp "$install_dir/.notre.XXXXXX") || die "cannot write a temporary file in $install_dir"
  trap 'rm -f -- "$staged"' 0 1 2 15
  curl -fsSL --retry 2 --output "$staged" "${release_url}${asset}" ||
    die "downloading ${release_url}${asset} failed: check the network and any proxy settings, then run the installer again"
  actual=$(hash_of "$staged")
  [ "$actual" = "$expected" ] ||
    die "the downloaded $asset does not match SHA256SUMS ($actual is not $expected): nothing was installed. Run the installer again; if it keeps failing the published asset is wrong"
  chmod 755 "$staged" || die "cannot make $staged executable"
  mv -f -- "$staged" "$installed" || die "cannot replace $installed"
  trap - 0 1 2 15
  note "installed $program $version_label at $installed (SHA256 ok)"
fi

case ":$PATH:" in
  *":$install_dir:"*) ;;
  *)
    note ""
    note "$install_dir is not on your PATH. Add it, then open a new terminal:"
    # The file that is read is the one belonging to the shell that runs the terminal, not the login shell of the past:
    # zsh reads ~/.zshrc, bash reads ~/.bashrc (~/.bash_profile on macOS, whose login shells skip ~/.bashrc), fish keeps
    # PATH in a universal variable and has its own command for it, and everything else falls back to ~/.profile.
    shell=${SHELL:-}
    case ${shell##*/} in
      zsh)
        note "  echo 'export PATH=\"$install_dir:\$PATH\"' >> ~/.zshrc"
        ;;
      bash)
        if [ "$target" = darwin-arm64 ] || [ "$target" = darwin-x64 ]; then
          note "  echo 'export PATH=\"$install_dir:\$PATH\"' >> ~/.bash_profile"
        else
          note "  echo 'export PATH=\"$install_dir:\$PATH\"' >> ~/.bashrc"
        fi
        ;;
      fish)
        note "  fish_add_path \"$install_dir\""
        ;;
      *)
        note "  echo 'export PATH=\"$install_dir:\$PATH\"' >> ~/.profile"
        ;;
    esac
    ;;
esac

# `curl … | sh` leaves stdin at EOF and stdout on the terminal, so stdout is what says "a person is watching". A CI job
# or a pipe gets the next command instead of a server it cannot see; NOTRE_SETUP=1 overrides that, --no-setup and
# NOTRE_NO_SETUP=1 the other way.
interactive=false
if [ -t 1 ] && [ -z "${CI:-}" ]; then
  interactive=true
fi
if [ -n "$skip_setup" ]; then
  interactive=false
fi
if [ -n "$start_setup" ]; then
  interactive=true
fi

if [ "$interactive" = true ]; then
  note ""
  # The setup server owns the terminal from here: Ctrl+C stops it, and its exit status is this script's.
  exec "$installed" setup --web
fi

note ""
note "next: notre setup --web   # serves the setup page and opens it in your browser"
