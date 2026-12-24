# Web app

A server serves the whole NOTREcode web UI itself: `notre serve` answers `/` with the build it carries (`GET /`, `/assets/*`,
and each plugin's `/ui/frame/*` document under its own narrow policy). `/ui/frame/page` is the constant document an agent-made page is
drawn in (`PageFrame`, `@notrecode/runtime-contracts/page-frame`): an opaque origin with inline scripts and no network. How a browser signs in is `web-auth`'s
([plugins/web-auth/README.md](../web-auth/README.md)).

- The rail foot's Copy the NOTREcode URL puts this server's address (`runtime.info`) on the clipboard.

The servers this installation signs into are `paired-servers`' ([plugins/paired-servers/README.md](../paired-servers/README.md)).
