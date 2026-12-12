import { Option, Result, Schema } from 'effect'
import { Base64Url } from 'effect/encoding'

/**
 * What a helper mints before anyone joins: the assistant's side of a help session where the other person has nothing
 * installed.
 *
 * The blob carries the helper's peer pairing link (the host calls `assist.deliver` on it and nothing else), the helper's
 * name, and what the host will be asked to allow. It contains no host secret and no device credential: the host proves
 * itself by pairing, and its consent screen can narrow the scope, never widen it.
 */

const invitePrefix = 'notre-invite-1:'

/** The scopes the host can grant, narrowest first (`plugins/assist/src/scopes.ts`). */
export const InviteScope = Schema.Literals(['read', 'files', 'shell'])

export const Invite = Schema.Struct({
  /** Random, single use: `assist.deliver` refuses a second delivery for the same invite. */
  id: Schema.NonEmptyString,
  /** The helper's `devices.pair { peer: true }` link: where the host delivers its own pairing link. */
  peerLink: Schema.NonEmptyString,
  /** What the host sees next to the request, so it knows who is asking. */
  helper: Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(80)),
  /** What the helper asked for; the host may narrow it on its consent screen, never widen it. */
  scope: InviteScope,
  /**
   * The helper's `relay.appUrl`: a host with no installation of its own needs a page URL to mint its pairing link, and the
   * same relay already carries the peer pairing, so it must be reachable from the host anyway.
   */
  relayAppUrl: Schema.NonEmptyString,
  /** How long the helper asked to stay, 1 minute to one year. */
  minutes: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 525_600 })),
})
export type Invite = typeof Invite.Type

const textEncoder = new TextEncoder()
const textDecoder = new TextDecoder()
const decodeInvite = Schema.decodeUnknownOption(Schema.fromJsonString(Invite))

export const Invites = {
  /** `notre-invite-1:<base64url(json)>`: one shell argument, so a host pastes the whole line. */
  encode: (invite: Invite): string => `${invitePrefix}${Base64Url.encode(textEncoder.encode(JSON.stringify(invite)))}`,
  /** `None` for anything that is not this protocol's blob, or that does not decode exactly. */
  decode: (value: string): Option.Option<Invite> => {
    const trimmed = value.trim()
    if (!trimmed.startsWith(invitePrefix)) return Option.none()
    const decoded = Base64Url.decode(trimmed.slice(invitePrefix.length))
    if (!Result.isSuccess(decoded)) return Option.none()
    return decodeInvite(textDecoder.decode(decoded.success))
  },
}

/** The release assets the one-liner can know about: the helper cannot see the host's machine, so all four carry a hash. */
const assetTargets = ['darwin-arm64', 'darwin-x64', 'linux-x64', 'linux-arm64'] as const
type AssetTarget = (typeof assetTargets)[number]
export type ReleaseSums = Readonly<Record<AssetTarget, string>>

const sumLine = /^([0-9a-f]{64})\s+\*?(?:notre-)?(\S+)$/u

export const ReleaseSums = {
  /**
   * The four hashes a `cli-v*` release publishes in `SHA256SUMS`. All four are required: a line minted on one machine
   * runs on every host platform, so a missing asset would make the host silently unverifiable.
   */
  parse: (text: string): Option.Option<ReleaseSums> => {
    const found: Partial<Record<AssetTarget, string>> = {}
    for (const line of text.split('\n')) {
      const match = sumLine.exec(line.trim())
      const hash = match?.[1]
      const name = match?.[2]
      if (hash === undefined || name === undefined) continue
      const target = assetTargets.find(candidate => candidate === name)
      if (target !== undefined) found[target] = hash
    }
    const darwinArm64 = found['darwin-arm64']
    const darwinX64 = found['darwin-x64']
    const linuxX64 = found['linux-x64']
    const linuxArm64 = found['linux-arm64']
    if (darwinArm64 === undefined || darwinX64 === undefined || linuxX64 === undefined || linuxArm64 === undefined) return Option.none()
    return Option.some({ 'darwin-arm64': darwinArm64, 'darwin-x64': darwinX64, 'linux-x64': linuxX64, 'linux-arm64': linuxArm64 })
  },
}

export interface ReleaseBaseUrlOptions {
  /** This build's version: the mirror keeps one directory per version (`cli/<version>`). */
  readonly version: string
  /** `--release-url`: an explicit mirror for this run, ahead of the setting. */
  readonly flag: string | undefined
  /** `assist.releaseBaseUrl` from the installation's config.json. */
  readonly setting: string | undefined
}

/**
 * The public mirror of this version's release assets: the `notre-releases` R2 bucket over its `r2.dev` subdomain
 * (`README.md`, "Hosting the release binaries"). GitHub serves Release assets only to authenticated callers while the
 * repository is private, so this default is what makes the one-liner work on a host with nothing installed; it moves back
 * to the version's GitHub Release once the repository is public.
 */
const releaseMirrorBaseUrl = 'https://pub-03b1bc87d4bf4953be2823797a4755e0.r2.dev'

/** Where this build's release assets live: a public mirror by setting, this version's public mirror otherwise. */
export const ReleaseBaseUrl = {
  /** This version's directory on the mirror, which serves its `notre` binaries and `SHA256SUMS`. */
  mirror: (version: string) => `${releaseMirrorBaseUrl}/cli/${version}`,
  /**
   * Where the one-liner downloads `notre` and where `notre assist` reads `SHA256SUMS`: the flag, then the configured setting,
   * then this version's public mirror.
   */
  resolve: (options: ReleaseBaseUrlOptions): string => {
    const chosen = [options.flag, options.setting].map(value => value?.trim()).find(value => value !== undefined && value !== '')
    return (chosen ?? ReleaseBaseUrl.mirror(options.version)).replace(/\/+$/u, '')
  },
}

export interface OneLinerOptions {
  /** The `notre-invite-1:` blob, quoted into the final command. */
  readonly invite: string
  /** Where the release assets live, without a trailing slash (`https://pub-03b1bc87d4bf4953be2823797a4755e0.r2.dev/cli/0.0.1`). */
  readonly baseUrl: string
  readonly sums: ReleaseSums
}

const checksumRefusal =
  'notre: the download does not match the checksum in this line, so it was not run. Ask the other person for a fresh line (a release may have been replaced).'

/**
 * The one line the host pastes into a terminal: download this platform's release binary into a temporary directory,
 * check it against the hash embedded here (never one fetched from the same server), then run the host's side. No install,
 * no sudo, no file left behind: the trap removes the temporary directory on exit, error or Ctrl-C, and the host side
 * keeps its installation in a temporary home of its own (`--temporary-home`).
 */
export const oneLiner = (options: OneLinerOptions): string => {
  const base = options.baseUrl.replace(/\/+$/u, '')
  const sums = options.sums
  return (
    [
      `d=$(mktemp -d) || { echo "notre: could not create a temporary directory" >&2; exit 1; } ;`,
      `trap 'rm -rf "$d"' EXIT HUP INT TERM ;`,
      `case "$(uname -s)-$(uname -m)" in`,
      `Darwin-arm64) asset=darwin-arm64; sum=${sums['darwin-arm64']} ;;`,
      `Darwin-x86_64) asset=darwin-x64; sum=${sums['darwin-x64']} ;;`,
      `Linux-x86_64) asset=linux-x64; sum=${sums['linux-x64']} ;;`,
      `Linux-aarch64|Linux-arm64) asset=linux-arm64; sum=${sums['linux-arm64']} ;;`,
      `*) echo "notre: no release binary for $(uname -s)-$(uname -m) yet: macOS arm64, Intel Mac, Linux x64 and Linux arm64 are covered" >&2; exit 1 ;;`,
      `esac ;`,
      `curl -fsSLo "$d/notre" "${base}/notre-$asset" || { echo "notre: downloading the NOTREcode binary failed; check that this machine is online, then run the whole line again" >&2; exit 1; } ;`,
      `if command -v shasum >/dev/null 2>&1; then echo "$sum  $d/notre" | shasum -a 256 -c - >/dev/null || { echo "${checksumRefusal}" >&2; exit 1; }; elif command -v sha256sum >/dev/null 2>&1; then echo "$sum  $d/notre" | sha256sum -c - >/dev/null || { echo "${checksumRefusal}" >&2; exit 1; }; else echo "notre: this machine has neither shasum nor sha256sum, so the download cannot be verified; refusing to run it" >&2; exit 1; fi ;`,
      `chmod +x "$d/notre" || { echo "notre: could not make the downloaded binary executable" >&2; exit 1; } ;`,
      // Not `exec`: the shell must outlive the binary for its trap to delete the directory. --temporary-home keeps the
      // session's installation out of this machine's home too.
      `"$d/notre" get-help --join '${options.invite}' --temporary-home`,
    ]
      // One shell line, not a block: the host pastes it whole into any sh, and nothing reflows mid-command.
      .join(' ')
      .replaceAll('\n', ' ')
  )
}
