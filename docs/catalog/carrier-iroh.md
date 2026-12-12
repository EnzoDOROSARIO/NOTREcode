---
readme: plugins/carrier-iroh/README.md
---

Direct peer-to-peer paths for relay pairing and help sessions: iroh (QUIC with hole punching) raced against the relay, the first that connects carries the same end-to-end encrypted channel. Off by default.

## Use cases

1. **Get help from someone on the same Wi-Fi or across NAT**: `notre get-help` offers an iroh reach beside the relay; the helper's `notre join` connects directly when it can and both screens say `direct (iroh)`.
2. **Keep third parties out**: set `relays` to `[]` and iroh uses LAN and address-known paths only, never n0's public relays; the relay path still works.
3. **A machine without iroh support (Intel Mac)**: the binding is absent, nothing listens, and pairing falls back to the relay with no error.

## Key settings

1. `carrier-iroh.relays`: unset uses n0's public iroh relays for hole punching; `[]` disables them; a list of URLs names your own `iroh-relay`.
2. `carrier-iroh.bindAddr`: the local address the endpoint binds (default any interface, an ephemeral port).
