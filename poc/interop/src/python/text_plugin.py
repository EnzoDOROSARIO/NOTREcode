"""A notrecode plugin written in Python: replaces `text.slugify` and finalizes `notes.create`."""

import re
import threading
import unicodedata

from notrecode_stdio import OperationError, Plugin

# Hot-replacement tests rewrite this line to prove the new process serves new calls.
SUFFIX = ""

plugin = Plugin("py-text", "1.0.0")

# Tests hold a "slow" call in flight with explicit signals instead of sleeps: "await slow" returns once a slow call is
# running, "release" lets it finish.
slow_started = threading.Event()
slow_released = threading.Event()


@plugin.impl("text.slugify", name="slugify")
def slugify(input, _invocation):
    text = input["text"]
    if text == "await slow":
        slow_started.wait(10)
        return {"slug": "await-slow"}
    if text == "release":
        slow_released.set()
        return {"slug": "release"}
    if "slow" in text:
        slow_started.set()
        slow_released.wait(10)
    if "bad output" in text:
        return {"slug": "Not A Slug"}
    ascii_text = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
    base = re.sub(r"[^a-z0-9]+", "-", ascii_text.lower()).strip("-")
    return {"slug": base + SUFFIX}


@plugin.finalize("notes.create", name="tags")
def normalize_tags(output, _input, _invocation):
    tags = sorted({tag.strip().lower() for tag in output["tags"] if tag.strip()})
    if "spam" in tags:
        raise OperationError({"_tag": "NoteRejected", "reason": "tag 'spam' is not allowed; remove it and retry"})
    return {**output, "tags": tags}


if __name__ == "__main__":
    plugin.run()
