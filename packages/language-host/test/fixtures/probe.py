"""A stdio plugin that probes its own confinement: writes, connects and spawns, answering what happened."""

import os
import socket
import subprocess
import sys
import threading

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "examples", "python"))

from notrecode_plugin import Plugin  # noqa: E402

plugin = Plugin("probe", "1.0.0")
ANY = {"type": "object", "properties": {}}
STRING = {"type": "string"}
release = threading.Event()

for operation in ["probe.write", "probe.connect", "probe.spawn", "probe.hold", "probe.release", "probe.pid"]:
    plugin.operation(id=operation, kind="query", description=f"Probe {operation}.", input=ANY, output=STRING, expose={"internal": "a test probe"})


def errno_of(error):
    return f"denied: {getattr(error, 'errno', None) or type(error).__name__}"


@plugin.impl("probe.write", "write")
def write(payload, _ctx):
    try:
        with open(payload["path"], "w") as handle:
            handle.write("x")
        return "written"
    except OSError as error:
        return errno_of(error)


@plugin.impl("probe.connect", "connect")
def connect(payload, _ctx):
    try:
        socket.create_connection(("127.0.0.1", payload["port"]), timeout=1).close()
        return "connected"
    except OSError as error:
        return errno_of(error)


@plugin.impl("probe.spawn", "spawn")
def spawn(_payload, _ctx):
    try:
        subprocess.run(["/usr/bin/true"], check=True)
        return "spawned"
    except OSError as error:
        return errno_of(error)


@plugin.impl("probe.hold", "hold")
def hold(_payload, _ctx):
    release.wait()
    return "released"


@plugin.impl("probe.release", "release")
def do_release(_payload, _ctx):
    release.set()
    return "ok"


@plugin.impl("probe.pid", "pid")
def pid(_payload, _ctx):
    return str(os.getpid())


if __name__ == "__main__":
    plugin.run()
