---
readme: plugins/drop/README.md
---

Send one thing — a text, a file, or a sealed secret — to one recipient: one of the owner's paired devices, a person in a
thread, or another installation. Every recipient kind is authorized by a policy that already exists (relay devices,
thread access, federation peers), so the same operations reach a phone over the relay, a laptop on the LAN address, a
federated installation and a browser on the served UI, and nothing depends on Tailscale.

In the client, a send resolves the target by name through `mao drop targets`, reads the file or the text on the sender's
side, seals a secret against the recipient's registered public key before it leaves the machine, and records one row the
recipient sees through the inbox notification and `mao drop list --box inbox`. Opening a secret returns the envelope
once; accepting it writes the value through the secret store and answers only `secret:<ALIAS>`. The plugin ships off by
default: enable it with `mao plugins enable drop`.

## Use cases

1. **Send the build log to my phone**: pair the phone as a relay device, `mao drop phone build.log`, and the phone gets one notification; the file expires with the drop instead of living in a cloud store.
2. **Hand a key to the person I am working with**: `mao drop bob --secret`, type it into a no-echo prompt, and it arrives sealed to bob's key; the server, the agent and the notification body never see the value.
3. **Send a file into a thread**: drop a file at a participant of that thread, so the recipient's own installation stores it and the drop's audit trail says who sent it, when and to which kind of target.

## Key settings

1. `drop.maxBytes`: largest file a drop carries (20 MiB by default, never above the artifact store's own limit).
2. `drop.ttlSeconds`: how long an unopened drop lasts (one day by default, between one minute and seven days).
3. `drop.preview`: put an 80-character preview of a **text** drop in the notification body; off by default, and a secret never gets one.
4. `drop.receiveFrom`: which peers may drop into this installation — `known` senders, `ask` first, or `off`.
5. `drop.agentSecrets`: let an agent open or accept a secret; off by default, so an agent only ever receives a reference.
