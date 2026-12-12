---
readme: plugins/carrier-lan/README.md
---

Pair over direct TCP on the local network when both installations enable the LAN carrier. The same encrypted channel and owner approval apply. If the direct path is unavailable, pairing can still use the relay. Off by default.

## Use cases

1. **Pair with someone on the same local network**: share a code from `notre get-help --method code`. The offer includes LAN candidates and the joiner tries LAN before iroh and the relay.
2. **Pair two installations on the same machine**: set `carrier-lan.bindAddr` to `127.0.0.1:0` to avoid opening a LAN-facing port.
3. **Pair two machines at home without the internet**: a laptop and a desktop on the same Wi-Fi pair over direct TCP even when the relay is unreachable; each side still approves the other.

## Key settings

1. `carrier-lan.bindAddr`: local TCP address and port. Default `0.0.0.0:0`; port `0` chooses an available port.
2. `carrier-lan.dialTimeoutMs`: time allowed for parallel LAN dials or an incoming preface, in milliseconds. Default `1500`.
3. `carrier-lan.hostnames`: include local IPv6 candidates when listening on a wildcard address. Default `true`.
