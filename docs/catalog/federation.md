---
readme: plugins/federation/README.md
---

This installation's did:key identity, the capabilities it grants other installations, and the peer-facing app they call: independent installations share threads, agents and fleet workers without a central authority. Off by default.

## Use cases

1. **Follow a teammate's thread**: their installation shares it; yours reads and watches it by its `notre://` name.
2. **Share an agent or a worker**: grant another installation a bounded capability instead of an account.
3. **Redact before sharing**: what leaves the installation passes the redaction rules.

## Key settings

1. `federation.publicUrl`: the URL peers reach this installation at (default the server's fixed address).
2. `federation.redaction`: what is redacted from shared content.
3. `federation.peerTimeoutMs`: how long a peer call may take.
