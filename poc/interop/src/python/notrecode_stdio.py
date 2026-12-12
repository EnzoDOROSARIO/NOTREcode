"""Minimal notrecode stdio plugin SDK: JSON-RPC 2.0, one JSON message per line, stdlib only.

The host validates every payload against the operation's Effect Schema, so this side stays a thin dispatcher.
"""

import json
import sys
import threading
from concurrent.futures import ThreadPoolExecutor

DOMAIN_ERROR = -32001
METHOD_NOT_FOUND = -32601
INVALID_PARAMS = -32602
INTERNAL_ERROR = -32603


class OperationError(Exception):
    """Raise with the operation's encoded error (e.g. {"_tag": "NoteRejected", "reason": "..."})."""

    def __init__(self, error):
        super().__init__(error.get("_tag", "OperationError"))
        self.error = error


class Plugin:
    def __init__(self, plugin_id, version):
        self.plugin_id = plugin_id
        self.version = version
        self._handlers = {}
        self._contributions = []
        self._write_lock = threading.Lock()

    def _register(self, operation, phase, name):
        def decorator(handler):
            self._contributions.append({"operation": operation, "phase": phase, "name": name})
            self._handlers[name] = (phase, handler)
            return handler

        return decorator

    def impl(self, operation, name):
        return self._register(operation, "impl", name)

    def finalize(self, operation, name):
        return self._register(operation, "finalize", name)

    def _send(self, message):
        line = json.dumps(message, separators=(",", ":"))
        with self._write_lock:
            sys.stdout.write(line + "\n")
            sys.stdout.flush()

    def _describe(self, _params):
        return {"plugin": self.plugin_id, "version": self.version, "contributions": self._contributions}

    def _invoke(self, params):
        entry = self._handlers.get(params.get("contribution"))
        if entry is None:
            raise LookupError(f"unknown contribution {params.get('contribution')!r}")
        phase, handler = entry
        invocation = params.get("invocation", {})
        if phase == "finalize":
            return handler(params["output"], params["input"], invocation)
        return handler(params["input"], invocation)

    def _handle(self, message):
        request_id = message.get("id")
        methods = {"describe": self._describe, "invoke": self._invoke}
        method = methods.get(message.get("method"))
        if method is None:
            self._send({"jsonrpc": "2.0", "id": request_id, "error": {"code": METHOD_NOT_FOUND, "message": f"unknown method {message.get('method')!r}"}})
            return
        try:
            result = method(message.get("params") or {})
            self._send({"jsonrpc": "2.0", "id": request_id, "result": result})
        except OperationError as error:
            self._send({"jsonrpc": "2.0", "id": request_id, "error": {"code": DOMAIN_ERROR, "message": str(error), "data": error.error}})
        except LookupError as error:
            self._send({"jsonrpc": "2.0", "id": request_id, "error": {"code": INVALID_PARAMS, "message": str(error)}})
        except Exception as error:  # noqa: BLE001 - every failure must become a JSON-RPC error, never a dead process
            self._send({"jsonrpc": "2.0", "id": request_id, "error": {"code": INTERNAL_ERROR, "message": f"{type(error).__name__}: {error}"}})

    def run(self):
        # Requests run concurrently so one slow call never blocks the pipe; EOF on stdin is the shutdown signal.
        with ThreadPoolExecutor(max_workers=8) as pool:
            for line in sys.stdin:
                if line.strip():
                    pool.submit(self._handle, json.loads(line))
