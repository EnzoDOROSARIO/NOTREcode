"""Drives a notrecode kernel from Python using only the manifest. Prints one JSON report for the TS test to assert on."""

import json
import sys
import time

from notrecode_client import Client, OperationError, SchemaViolation


def main(base_url, calls):
    client = Client(base_url, participant_id="py-demo")
    report = {"operations": sorted(client.operations)}
    report["created"] = client.call("notes.create", {"title": "Héllo Wörld", "body": "one two three", "tags": ["B", "a", "b "]})
    report["listed"] = client.call("notes.list", {"tag": "a"})
    report["slug"] = client.call("text.slugify", {"text": "Interop From Python"})
    try:
        client.call("notes.create", {"title": "", "body": "x"})
    except SchemaViolation as error:
        report["rejectedLocally"] = str(error)
    try:
        client._request("POST", "/operations/notes.create", {"title": 42, "body": "x"})
    except OperationError as error:
        report["rejectedByServer"] = {"status": error.status, "error": error.error}
    try:
        client.call("notes.create", {"title": "Buy pills", "body": "", "tags": ["spam"]})
    except OperationError as error:
        report["domainError"] = {"status": error.status, "error": error.error}
    started = time.perf_counter()
    for index in range(calls):
        client.call("text.slugify", {"text": f"call {index}"})
    elapsed = time.perf_counter() - started
    report["latency"] = {"calls": calls, "perCallUs": round(elapsed / calls * 1e6, 1)}
    print(json.dumps(report))


if __name__ == "__main__":
    # "-" reads the base URL from stdin, so the interpreter can start before the server is listening.
    base_url = sys.stdin.readline().strip() if sys.argv[1] == "-" else sys.argv[1]
    main(base_url, int(sys.argv[2]) if len(sys.argv) > 2 else 100)
