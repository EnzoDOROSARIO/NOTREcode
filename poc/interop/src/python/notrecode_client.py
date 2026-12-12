"""Python client for a notrecode kernel over HTTP. Stdlib only.

Everything it knows about the operations comes from `GET /manifest`: kinds, and JSON Schemas (draft 2020-12) that it uses to
validate inputs before sending and outputs after receiving. The server's Effect decoder stays the final authority.
"""

import json
import re
import urllib.error
import urllib.request

_TYPES = {
    "object": lambda value: isinstance(value, dict),
    "array": lambda value: isinstance(value, list),
    "string": lambda value: isinstance(value, str),
    "integer": lambda value: isinstance(value, int) and not isinstance(value, bool),
    "number": lambda value: isinstance(value, (int, float)) and not isinstance(value, bool),
    "boolean": lambda value: isinstance(value, bool),
    "null": lambda value: value is None,
}


class SchemaViolation(Exception):
    pass


class OperationError(Exception):
    def __init__(self, status, error):
        super().__init__(f"{status} {error.get('_tag')}: {error.get('reason') or error.get('message')}")
        self.status = status
        self.error = error


def validate(schema, value, root=None, path="$"):
    """Subset of JSON Schema 2020-12 that Effect's generator emits for plain data contracts."""
    root = schema if root is None else root
    errors = []

    def fail(message):
        errors.append(f"{path}: {message}")

    if schema is True or schema == {}:
        return errors
    if schema is False:
        return [f"{path}: no value allowed"]
    if "$ref" in schema:
        name = schema["$ref"].removeprefix("#/$defs/")
        errors += validate(root["$defs"][name], value, root, path)
    if "type" in schema:
        types = schema["type"] if isinstance(schema["type"], list) else [schema["type"]]
        if not any(_TYPES[kind](value) for kind in types):
            return errors + [f"{path}: expected {'|'.join(types)}, got {type(value).__name__}"]
    if "enum" in schema and value not in schema["enum"]:
        fail(f"expected one of {schema['enum']}")
    if "const" in schema and value != schema["const"]:
        fail(f"expected {schema['const']!r}")
    if isinstance(value, str):
        if len(value) < schema.get("minLength", 0):
            fail(f"shorter than {schema['minLength']}")
        if "maxLength" in schema and len(value) > schema["maxLength"]:
            fail(f"longer than {schema['maxLength']}")
        if "pattern" in schema and re.search(schema["pattern"], value) is None:
            fail(f"does not match {schema['pattern']}")
    if _TYPES["number"](value):
        if "minimum" in schema and value < schema["minimum"]:
            fail(f"below {schema['minimum']}")
        if "maximum" in schema and value > schema["maximum"]:
            fail(f"above {schema['maximum']}")
    if isinstance(value, list) and "items" in schema:
        for index, item in enumerate(value):
            errors += validate(schema["items"], item, root, f"{path}[{index}]")
    if isinstance(value, dict):
        properties = schema.get("properties", {})
        for key in schema.get("required", []):
            if key not in value:
                fail(f"missing required {key!r}")
        for key, item in value.items():
            if key in properties:
                errors += validate(properties[key], item, root, f"{path}.{key}")
            elif schema.get("additionalProperties") is False:
                fail(f"unexpected property {key!r}")
    for keyword, needed in (("anyOf", lambda count, _total: count >= 1), ("oneOf", lambda count, _total: count == 1)):
        if keyword in schema:
            passing = sum(1 for branch in schema[keyword] if not validate(branch, value, root, path))
            if not needed(passing, len(schema[keyword])):
                fail(f"{keyword} matched {passing} branches")
    for branch in schema.get("allOf", []):
        errors += validate(branch, value, root, path)
    return errors


class Client:
    def __init__(self, base_url, participant_id="python-client", participant_kind="service"):
        self.base_url = base_url.rstrip("/")
        self.headers = {"content-type": "application/json", "x-notrecode-participant-id": participant_id, "x-notrecode-participant-kind": participant_kind}
        manifest = self._request("GET", "/manifest")
        if manifest.get("manifestVersion") != 1 or manifest.get("encoding") != "effect-canonical-json":
            raise SchemaViolation(f"unsupported manifest {manifest.get('manifestVersion')}/{manifest.get('encoding')}")
        self.operations = {operation["id"]: operation for operation in manifest["operations"]}

    def _request(self, method, path, body=None):
        data = None if body is None else json.dumps(body).encode()
        request = urllib.request.Request(self.base_url + path, data=data, method=method, headers=self.headers)
        try:
            with urllib.request.urlopen(request) as response:
                return json.loads(response.read())
        except urllib.error.HTTPError as error:
            payload = json.loads(error.read())
            raise OperationError(error.code, payload["error"]) from None

    def call(self, operation_id, input):
        operation = self.operations.get(operation_id)
        if operation is None:
            raise KeyError(f"{operation_id} is not in the manifest; known: {sorted(self.operations)}")
        if operation["kind"] not in ("query", "mutation"):
            raise ValueError(f"{operation_id} is a {operation['kind']}; only query and mutation are callable over HTTP")
        problems = validate(operation["input"], input)
        if problems:
            raise SchemaViolation(f"{operation_id} input: {'; '.join(problems)}")
        try:
            output = self._request("POST", f"/operations/{operation_id}", input)["output"]
        except OperationError as error:
            if error.status == 422 and "error" in operation and validate(operation["error"], error.error):
                raise SchemaViolation(f"{operation_id} error does not match its contract: {error.error}") from error
            raise
        problems = validate(operation["output"], output)
        if problems:
            raise SchemaViolation(f"{operation_id} output: {'; '.join(problems)}")
        return output
