# @maocode/notification-os

OS notifications with one-click actions for the person at this machine. Off by default: a popup interrupts the user
and spawns a process. Enable it on the machine that runs `mao serve` inside a desktop session:

```sh
mao plugins enable notification-os
```

It observes the neutral `notify.publish` and shows only events the receiver (the inbox center) accepted, of the kinds in
`plugins.builtin.notification-os.config.kinds` (default `web.access-request`), addressed to the installation's
participant. It adds no operation and no hook on any other one.

| Platform | Notifier                                       | Buttons                       |
| -------- | ---------------------------------------------- | ----------------------------- |
| Linux    | `notify-send` (libnotify 0.8+, `--action`)     | Approve / Deny                |
| Linux    | older `notify-send`                            | none: a plain notification    |
| macOS    | `terminal-notifier` 3+ (`-action`, `-timeout`) | Approve / Deny (Options menu) |
| macOS    | `osascript display notification`               | none: a plain notification    |

## What a click does

The notifier prints the clicked action; the plugin runs that action's operation (`web.approveAccess` /
`web.denyAccess`) through the kernel as the installation's participant, with the input the notification contract
builds (`{ id: subject.id }`). The operation re-checks the request when it runs: one already approved, denied or expired
refuses, and a follow-up notification says so. A request decided elsewhere (the CLI, the web inbox) stops the wait. A
body click, a dismissal or a timeout runs nothing.

## What it never shows

The title and the subject label (the match code) only. Never the event body (it names commands and the home), the
payload, the browser's request id or a token. Arguments go to the notifier as argv, never through a shell; the
notify-send body is markup-escaped and `--` ends its options.

## A server without a desktop

`notify-send` talks to the session's notification daemon over D-Bus. A `mao serve` running as a **systemd user service
in a graphical login** inherits `DBUS_SESSION_BUS_ADDRESS` (`unix:path=/run/user/<uid>/bus`) and works. One started over
ssh, as a system service or on a headless machine has no session bus: the first notification logs one warning with the
recovery path and every request still waits in the inbox, `mao web requests` and the web bell. On macOS the same holds
for ssh and root launchd daemons: notifications belong to the logged-in GUI user.
