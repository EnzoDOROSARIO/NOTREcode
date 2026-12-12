---
readme: plugins/portals/README.md
---

A portal is one local `127.0.0.1` port of a thread owner's machine, reachable by everyone who may read the thread, with
an expiry, a revoke and an audit trail. Amp Portals parity without a central server: a caller names a port, never a host,
so nothing public is opened by accident. Off by default, because enabling it lets a local dev server leave this machine.

## Use cases

1. **Show a dev server to the person reviewing the thread**: `notre portals open <thread> --port 5173` probes the port and
   returns a `ptl_…` id; the thread header's Portals panel opens it in a browser through the `notre serve` gateway, one
   listener per portal on its own origin.
2. **Give a paired installation the same page**: `notre portals link <id>` prints a `notre-portal:…` link carrying the
   owner's relay address; `notre portals attach <link>` serves it locally at `http://<id>.portal.localhost:<port>` (and a
   `127.0.0.1` form for curl and Safari) over the relay's end-to-end encrypted `portal` channel.
3. **A browser session that cannot touch NOTREcode**: `portals.ticket` mints a single-use, 60-second
   `/__notre_portal/enter?t=…` URL; the exchange sets an `HttpOnly; SameSite=Lax` `notre_portal_<id>` cookie and every later
   request is forwarded as that viewer. The harness's own session and cookies never reach the app.
4. **Close or let it expire instead of remembering**: `notre portals close <id> --confirm` ends every open channel at once;
   an expired portal is refused on the next request, with no sweeper to trust. `notre portals audit` lists who connected,
   from which carrier, and every refusal.
5. **Long sessions**: `notre portals extend <id> --ttl-seconds 28800` pushes the expiry out, never backwards; past
   `portals.maxTtlSeconds` the call asks a person first.

## Key settings

1. `portals.defaultTtlSeconds`: lifetime of a new portal (default 28 800 s, 8 hours).
2. `portals.maxTtlSeconds`: longest lifetime, and the `extend` bound before an approval (default 604 800 s, 7 days).

Rights come from the members plugin: opening, closing, extending and the audit need `manage` on the thread; listing,
ticket and link need `read`, and a reader never sees the owner's port or process name. With membership off, only the
installation owner (or an agent acting for it) may use a portal. Public links are deferred; nothing is ever exposed
beyond the thread's readers.
