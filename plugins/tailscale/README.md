# @maocode/tailscale

Use this machine's tailnet from maocode: the other machines on it, `mao serve` reachable over HTTPS on a tailnet address
when asked, and Taildrop as a drop target. Off by default, because it spawns the `tailscale` CLI and reads the owner's
tailnet.

It never runs `tailscale funnel`, `up`, `down`, `set` or an ACL call. The only subcommands it runs are `status`, `serve`
and `file cp`, and a test asserts that every recorded call stays inside that list.

## Tailnet machines (`tailscale.machines`)

`mao tailscale machines` (the MCP tool and the palette read the same operation) runs `tailscale status --json` and
answers:

```
MACHINE  OS       ADDRESS      LAST SEEN
box-b    linux    100.64.0.2
box-c    windows  100.64.0.3
phone-a  iOS      100.64.0.4  2026-12-04T09:30:00.500Z
```

Online machines come first, then by name; this machine is left out because it is `self`, and MagicDNS names are shown
without their trailing dot. A tailnet without MagicDNS still lists machines by hostname, and every machine keeps its
first `100.x` address so a caller never needs DNS to reach it.

A Tailscale that is missing, logged out or not running answers one typed error with the step that fixes it:

1. `not-installed`: install it (or point `tailscale.binary` at it), or turn the plugin off.
2. `not-connected`: run `tailscale up`, then retry.
3. `permission`: run `sudo tailscale set --operator=$USER` once.
4. `timeout`: the daemon did not answer within `tailscale.timeoutSeconds`, with the command to run by hand.

While the plugin is enabled, `mao doctor` adds a `tailscale` finding: ok with how many machines answered, or the same
hint as a warning. A one-shot command never fails because Tailscale is missing unless it asked for a Tailscale feature.

## Settings

1. `tailscale.binary`: the program to run instead of `tailscale` from `PATH`.
2. `tailscale.timeoutSeconds`: how long one call may take before it is killed. Default 10.
3. `tailscale.serveHttpsPort`: the HTTPS port `mao tailscale serve start` asks for. Default 443.
4. `tailscale.maoPort`: the port a maocode on another tailnet machine serves on, used when suggesting machines. Default 7340.
