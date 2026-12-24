"""Reading an import's document within a memory the server can spare.

A document is up to `MAX_IMPORT_BYTES`, but what it costs is what it holds:
`json.loads` turns every key, value and list into an object, whether the
import knows it or not, and 32 MB of small ones is several hundred MB. So an
import is not parsed the way FastAPI parses a body:

  1. `check_marks`, on the bytes: a ceiling on the structure as a whole.
  2. `DocumentReader`, from the bytes to the validated model, never through a
     tree of dicts: what the model doesn't name is skipped, not built.
"""

from email.message import Message
from types import UnionType
from typing import Annotated, Any, BinaryIO, Union, get_args, get_origin

from fastapi.exceptions import RequestValidationError
from pydantic import BaseModel, ValidationError
from pydantic_core import SchemaValidator, core_schema

from api_errors import api_error

# Every key, value and list comes after one of these.
_MARKS = b"[{,:"
_CHUNK = 64 * 1024
_BOM = b"\xef\xbb\xbf"

# Set in the ASGI scope of an import that has its turn.
IMPORT_TURN = "ipmaze.import_turn"

# The marks a row may take, on average over MAX_IMPORT_ROWS rows. Written in
# full, the largest row (an appliance) takes about 40: a new field there raises this
# (`test_a_full_document_at_the_row_ceiling_has_room`), and the docs with it.
MARKS_PER_ROW = 46


def is_json(content_type: str | None) -> bool:
    """Whether FastAPI parses a body of this Content-Type as JSON: the same
    reading of the header as its own (`fastapi/routing.py`)."""
    if not content_type:
        return False
    message = Message()
    message["content-type"] = content_type
    subtype = message.get_content_subtype()
    return message.get_content_maintype() == "application" and (
        subtype == "json" or subtype.endswith("+json")
    )


def count_marks(file: BinaryIO) -> int:
    """How many `_MARKS` a JSON document has outside its strings.

    Exact for as far as a parser would get: UTF-8 has no `"` inside another
    character, and a document in any other encoding is not parsed at all."""
    total = 0
    inside = 0  # 1 while a string goes on in the next chunk
    held = b""  # a backslash whose escaped character is in the next chunk
    while chunk := file.read(_CHUNK):
        chunk = (held + chunk).replace(b"\\\\", b"")
        held = b"\\" if chunk.endswith(b"\\") else b""
        if held:
            chunk = chunk[:-1]
        parts = chunk.replace(b'\\"', b"").split(b'"')
        outside = b"".join(parts[inside::2])
        total += len(outside) - len(outside.translate(None, _MARKS))
        inside ^= (len(parts) - 1) & 1
    return total


def check_marks(file: BinaryIO, max_rows: int) -> None:
    """413 for a document with more structure than `max_rows` full rows."""
    count, limit = count_marks(file), max_rows * MARKS_PER_ROW
    if count > limit:
        raise api_error("import_too_many_values", count=count, limit=limit)


def _bare(annotation: Any) -> Any:
    """The type inside `Optional[…]` and `Annotated[…]`."""
    while True:
        origin = get_origin(annotation)
        if origin is Annotated:
            annotation = get_args(annotation)[0]
        elif origin in (Union, UnionType):
            annotation = next(a for a in get_args(annotation) if a is not type(None))
        else:
            return annotation


def _is_model(annotation: Any) -> bool:
    return isinstance(annotation, type) and issubclass(annotation, BaseModel)


# A validator that runs before the type's own is handed the value as Python
# objects, whatever it is: a list or an object is refused here first.
_SINGLE = core_schema.custom_error_schema(
    core_schema.nullable_schema(
        core_schema.union_schema(
            [
                core_schema.str_schema(strict=True),
                core_schema.bool_schema(strict=True),
                core_schema.int_schema(strict=True),
                core_schema.float_schema(strict=True),
            ],
            mode="left_to_right",
        )
    ),
    custom_error_type="single_value_expected",
    custom_error_message="Input should be a single value, not a list or an object",
)


def _after(function, schema):
    return core_schema.no_info_after_validator_function(function, schema)


_DROPPED = _after(lambda _: None, _SINGLE)


def _rows_in(annotation: Any) -> tuple[Any, bool]:
    """A schema that makes of a value the number of items of its lists, at any
    depth, and keeps nothing else; and whether the value may have any. A null
    passes: whether it may be one is for the document's own validation to say."""
    bare = _bare(annotation)
    if get_origin(bare) is list:
        item, nested = _rows_in(get_args(bare)[0])
        count = (lambda found: len(found) + sum(filter(None, found))) if nested else len
        items = core_schema.list_schema(item if nested else _DROPPED, fail_fast=True)
        return core_schema.nullable_schema(_after(count, items)), True
    if _is_model(bare):
        fields, counted = {}, []
        for name, field in bare.model_fields.items():
            key = field.alias or name
            schema, nested = _rows_in(field.annotation)
            fields[key] = core_schema.typed_dict_field(schema, required=False)
            if nested:
                counted.append(key)
        row = core_schema.typed_dict_schema(fields, extra_behavior="ignore")
        count = lambda found: sum(found.get(key) or 0 for key in counted)  # noqa: E731
        return core_schema.nullable_schema(_after(count, row)), True
    return _SINGLE, False


class DocumentReader:
    """Reads the JSON of one model whose lists hold its rows."""

    def __init__(self, document: type[BaseModel]):
        self.document = document
        self._rows = SchemaValidator(_rows_in(document)[0])

    def count_rows(self, body: bytes) -> int:
        """The items of every list of the document, the lists inside a row
        included — read off the models, so a new one counts unnamed here."""
        return self._rows.validate_json(body) or 0

    def read(self, body: bytes, max_rows: int) -> BaseModel:
        """The validated document. 413 over `max_rows`, before any row is
        validated: that alone is most of the cost of a document that will be
        refused. What is wrong with it is FastAPI's own 422, without the
        refused input: for a missing key that is everything around it."""
        body = body.removeprefix(_BOM)
        try:
            rows = self.count_rows(body)
            if rows > max_rows:
                raise api_error("import_too_many_rows", count=rows, limit=max_rows)
            return self.document.model_validate_json(body)
        except ValidationError as e:
            raise RequestValidationError(
                [
                    {**error, "loc": ("body", *error["loc"])}
                    for error in e.errors(include_url=False, include_input=False)
                ]
            ) from None
