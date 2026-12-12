"""notrecode language-host SDK for Python: JSON lines over stdio, standard library only.

Protocol 1 (packages/language-host/src/protocol.ts): the plugin writes a `hello` line, then answers `invoke` frames with
`result`, `error` (the operation's typed error) or `fault` (a bug, with a recovery hint). While a call runs it may
`call` the kernel; the host answers with `reply`. EOF on stdin is the shutdown signal. The host validates every value
against the operation's contract, so this side stays a thin dispatcher.
"""

import json
import sys
import threading
from concurrent.futures import Future, ThreadPoolExecutor

PROTOCOL = 1


class OperationError(Exception):
    """Raise with the operation's encoded error, e.g. {"_tag": "EmptyText", "hint": "..."}."""

    def __init__(self, error):
        super().__init__(error.get("_tag", "OperationError") if isinstance(error, dict) else str(error))
        self.error = error


class Fault(Exception):
    """Raise for a bug the caller cannot recover from; `hint` tells the user what to do."""

    def __init__(self, message, hint=None):
        super().__init__(message)
        self.hint = hint


class Context:
    """What a handler gets besides its payload: the caller, and a way to call the kernel as that caller."""

    def __init__(self, plugin, run, invocation):
        self._plugin = plugin
        self._run = run
        self.invocation = invocation

    def invoke(self, operation, input):
        """Calls a kernel operation the plugin's grant lists; raises OperationError with the error (and its hint) otherwise."""
        reply = self._plugin._call(self._run, operation, input)
        if "error" in reply:
            raise OperationError(reply["error"])
        return reply.get("ok")


class Plugin:
    def __init__(self, plugin_id, version):
        self.plugin_id = plugin_id
        self.version = version
        self._operations = []
        self._contributions = []
        self._handlers = {}
        self._write_lock = threading.Lock()
        self._calls = {}
        self._calls_lock = threading.Lock()
        self._next_call = 0

    def operation(self, **spec):
        """Defines an operation: id, kind ("query" | "mutation"), description, input, output, error (JSON Schemas), expose."""
        self._operations.append(spec)

    def _register(self, phase, operation, name, options):
        def decorator(handler):
            self._contributions.append({"name": name, "operation": operation, "phase": phase, **options})
            self._handlers[name] = handler
            return handler

        return decorator

    def impl(self, operation, name, **options):
        return self._register("impl", operation, name, options)

    def admit(self, operation, name, **options):
        return self._register("admit", operation, name, options)

    def prepare(self, operation, name, **options):
        return self._register("prepare", operation, name, options)

    def finalize(self, operation, name, **options):
        return self._register("finalize", operation, name, options)

    def observe(self, operation, name, **options):
        return self._register("observe", operation, name, options)

    def _send(self, frame):
        line = json.dumps(frame, separators=(",", ":"))
        with self._write_lock:
            sys.stdout.write(line + "\n")
            sys.stdout.flush()

    def _call(self, run, operation, input):
        future = Future()
        with self._calls_lock:
            self._next_call += 1
            call_id = self._next_call
            self._calls[call_id] = future
        self._send({"t": "call", "id": call_id, "run": run, "operation": operation, "input": input})
        return future.result()

    def _invoke(self, frame):
        run = frame["id"]
        handler = self._handlers.get(frame["contribution"])
        try:
            if handler is None:
                raise Fault(f"no contribution named {frame['contribution']!r}", "Reinstall the plugin: its hello and handlers disagree.")
            value = handler(frame["payload"], Context(self, run, frame.get("invocation", {})))
            self._send({"t": "result", "id": run, "value": value})
        except OperationError as error:
            self._send({"t": "error", "id": run, "error": error.error})
        except Fault as error:
            self._send({"t": "fault", "id": run, "message": str(error), **({"hint": error.hint} if error.hint else {})})
        except Exception as error:  # noqa: BLE001 - every failure must become a frame, never a dead process
            self._send({"t": "fault", "id": run, "message": f"{type(error).__name__}: {error}"})

    def run(self):
        self._send({
            "t": "hello",
            "protocol": PROTOCOL,
            "plugin": {"id": self.plugin_id, "version": self.version},
            "operations": self._operations,
            "contributions": self._contributions,
        })
        # Calls run concurrently, so one slow call (or one waiting on the kernel) never blocks the pipe.
        with ThreadPoolExecutor(max_workers=8) as pool:
            for line in sys.stdin:
                if not line.strip():
                    continue
                frame = json.loads(line)
                kind = frame.get("t")
                if kind == "invoke":
                    pool.submit(self._invoke, frame)
                elif kind == "reply":
                    with self._calls_lock:
                        future = self._calls.pop(frame["id"], None)
                    if future is not None:
                        future.set_result(frame)
