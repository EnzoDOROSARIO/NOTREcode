"""text-tools: a notrecode plugin written in Python. Run by the language host; see notrecode.plugin.json."""

import os

from notrecode_plugin import OperationError, Plugin

plugin = Plugin("text-tools", "1.0.0")

TEXT = {"type": "object", "properties": {"text": {"type": "string"}}, "required": ["text"], "additionalProperties": False}

plugin.operation(
    id="text.wordcount",
    kind="query",
    description="Counts the words and characters of a text. Implemented in Python.",
    input=TEXT,
    output={
        "type": "object",
        "properties": {"words": {"type": "integer", "minimum": 0}, "characters": {"type": "integer", "minimum": 0}},
        "required": ["words", "characters"],
        "additionalProperties": False,
    },
    error={
        "type": "object",
        "properties": {"_tag": {"type": "string", "enum": ["EmptyText"]}, "hint": {"type": "string"}},
        "required": ["_tag", "hint"],
        "additionalProperties": False,
    },
    expose={"title": "Count words", "readOnly": True},
)

plugin.operation(
    id="text.greet",
    kind="query",
    description="Greets whoever demo.name names, through a kernel callback the grant must allow.",
    input={"type": "object", "properties": {}},
    output={"type": "object", "properties": {"greeting": {"type": "string"}}, "required": ["greeting"], "additionalProperties": False},
    expose={"title": "Greet", "readOnly": True},
)


@plugin.admit("text.wordcount", "no-secrets")
def no_secrets(payload, _ctx):
    if "password" in payload["text"].lower():
        return {"_tag": "Deny", "reason": "text-tools does not count texts that mention a password"}
    return {"_tag": "Allow"}


@plugin.impl("text.wordcount", "count")
def count(payload, _ctx):
    text = payload["text"]
    if text.strip() == "":
        raise OperationError({"_tag": "EmptyText", "hint": "Pass a text with at least one word."})
    if text == "crash now":
        os._exit(3)
    if text == "wrong shape":
        return {"words": "many"}
    return {"words": len(text.split()), "characters": len(text)}


@plugin.impl("text.greet", "greet")
def greet(_payload, ctx):
    name = ctx.invoke("demo.name", {})
    return {"greeting": f"hello {name} from Python"}


if __name__ == "__main__":
    plugin.run()
