/**
 * The recovery steps a Tailscale failure carries, ported from the owner's dshfiles plugin
 * (`public-access/src/tunnel.ts`, `tailscaleHint`): the same owner wrote both, so the wording stays the one they already
 * know. Every hint is an action the person can take from their terminal, never a dead end.
 */

export const notInstalledHint =
  'Tailscale is not installed here. Install it (https://tailscale.com/download, Nix: pkgs.tailscale) or point `mao config set tailscale.binary <path>` at it; `mao plugins disable tailscale` turns this off.'

export const notConnectedHint = 'Tailscale is not connected. Run `tailscale up`, then retry.'
