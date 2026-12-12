/**
 * The recovery steps a Tailscale failure carries, ported from the owner's dshfiles plugin
 * (`public-access/src/tunnel.ts`, `tailscaleHint`): the same owner wrote both, so the wording stays the one they already
 * know. Every hint is an action the person can take from their terminal, never a dead end.
 */

export const notInstalledHint =
  'Tailscale is not installed here. Install it (https://tailscale.com/download, Nix: pkgs.tailscale) or point `notre config set tailscale.binary <path>` at it; `notre plugins disable tailscale` turns this off.'

export const notConnectedHint = 'Tailscale is not connected. Run `tailscale up`, then retry.'

const permissionHint = 'Run `sudo tailscale set --operator=$USER` once, then retry.'

/** The link Tailscale prints when a tailnet admin must first allow HTTPS for this machine. */
const approvalUrlPattern = /https:\/\/login\.tailscale\.com\/\S+/u

const httpsApprovalHint = (link: string) => `Open ${link} to let this machine serve HTTPS, then retry.`

const httpsOffHint = 'Enable HTTPS certificates in the Tailscale admin console (DNS page).'

/** The fix for a `serve` failure, read from Tailscale's own words (and the approval link it prints and then waits on). */
export const serveHint = (output: string): string => {
  const link = approvalUrlPattern.exec(output)?.[0]
  if (link !== undefined) return httpsApprovalHint(link)
  if (/access denied|permission denied|--operator/iu.test(output)) return permissionHint
  if (/https.*not enabled|enable HTTPS|certificates/iu.test(output)) return httpsOffHint
  if (/not logged in|NeedsLogin|stopped/iu.test(output)) return notConnectedHint
  return 'Run the same `tailscale serve` command by hand to see why; a tailnet admin may have to allow HTTPS for this machine first.'
}
