# @notrecode/notification-os

OS notifications with one-click actions for the person at this machine. Off by default: a popup interrupts the user
and spawns a process. Enable it on the machine that runs `notre serve` inside a desktop session:

```sh
notre plugins enable notification-os
```

It observes the neutral `notify.publish` and shows only events the receiver (the inbox center) accepted, of the kinds in
`plugins.builtin.notification-os.config.kinds` (default `web.access-request`), addressed to the installation's
participant. It also observes the inbox's `notifications.deliver`, so the rows the inbox records itself (a run approval, a
failure, a mention, a program's terminal notice) pop up when their category routes them to the `desktop` channel. That
makes this the one desktop delivery system: an event a producer published pops once, and its recorded row never pops a
second time. It adds no operation and no hook on any other one.

| Row                                      | What pops                                                         |
| ---------------------------------------- | ----------------------------------------------------------------- |
| an event a producer published            | its title and subject label, with Approve / Deny when it has them |
| an inbox row with `desktop` in its route | its title and body, with the category's OS sound                  |

| Platform | Notifier                                       | Buttons                       |
| -------- | ---------------------------------------------- | ----------------------------- |
| Linux    | `notify-send` (libnotify 0.8+, `--action`)     | Approve / Deny                |
| Linux    | older `notify-send`                            | none: a plain notification    |
| macOS    | `terminal-notifier` 3+ (`-action`, `-timeout`) | Approve / Deny (Options menu) |
| macOS    | `osascript display notification`               | none: a plain notification    |
| Any      | a `forward` command you configure              | none: approve from the inbox  |

## Forward to a phone or a mailbox

A headless `notre serve` (a VPS, an ssh session) has no desktop notifier to talk to. Set `forward` instead and the plugin
runs that command on any platform, in place of the desktop notifier:

```sh
# a phone, through ntfy
notre config set plugins.builtin.notification-os.config.forward '["ntfy","publish","my-topic","{title} · {message}"]'
# a mailbox, through the local mailer
notre config set plugins.builtin.notification-os.config.forward '["mail","-s","{title} · {message}","me@example.com"]'
```

`{title}` and `{message}` (the match code) are replaced inside each argument, in one pass, and the argv runs directly:
never through a shell, and a `{message}` that appears inside the title stays literal. The privacy rule is unchanged, so
the body, the payload and the browser's request id are never passed.

There are no buttons: approve from `notre approve <code>` or the web inbox, and the request stays there until then. A
command that exits non-zero logs one warning naming the setting and the request stays in the inbox. Secrets stay in the
tool's own configuration (ntfy's `client.yml`, your mail client), never in this setting.

## What a click does

The notifier prints the clicked action; the plugin sends the event reference and action ID to `notify.act` as the
installation's participant. The receiver checks the recipient's current row and the registered action binding before
calling `web.approveAccess` or `web.denyAccess`. A stale, already-decided or expired request refuses, and a follow-up
notification says so. A request decided elsewhere (the CLI, the web inbox) stops the wait. A
body click, a dismissal or a timeout runs nothing.

## What it never shows

The title and the subject label (the match code) only. Never the event body (it names commands and the home), the
payload, the browser's request id or a token. Arguments go to the notifier as argv, never through a shell; the
notify-send body is markup-escaped and `--` ends its options.

## A server without a desktop

`notify-send` talks to the session's notification daemon over D-Bus. A `notre serve` running as a **systemd user service
in a graphical login** inherits `DBUS_SESSION_BUS_ADDRESS` (`unix:path=/run/user/<uid>/bus`) and works. One started over
ssh, as a system service or on a headless machine has no session bus: the first notification logs one warning with the
recovery path and every request still waits in the inbox, `notre web requests` and the web bell. On macOS the same holds
for ssh and root launchd daemons: notifications belong to the logged-in GUI user.
