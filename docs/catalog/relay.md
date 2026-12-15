---
readme: plugins/relay/README.md
screenshots: plugins/relay/artifacts/relay-desktop-01-pair.png, plugins/relay/artifacts/relay-phone-01-pair.png, plugins/relay/artifacts/relay-phone-02-paired.png, plugins/relay/artifacts/relay-phone-03-threads.png
recordings: plugins/relay/artifacts/relay-pair.txt
---

Reach your installation from a phone through an end-to-end encrypted relay: pair with a QR code, list and revoke devices, no open port. Off by default.

## Use cases

1. **Approve runs from your phone on the train**: `notre pair` shows a QR code; the phone then sees threads and approvals through the relay.
2. **Lose a phone, revoke it**: `notre devices revoke` cuts that device off at once.
3. **Connect two installations behind NAT**: peers pair the same way and talk end to end through the relay.

## Key settings

1. `relay.url`: the relay to dial out to.
2. `relay.pairingTtlSeconds`: how long a pairing QR code stays valid.
