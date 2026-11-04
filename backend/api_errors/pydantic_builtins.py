"""Pydantic's own error types (#332), never raised by us: a 422 entry carries
one of these as its `type` and its values in `ctx`, and the SPA translates it
like any other code. The English here mirrors pydantic's message closely
enough to read the same; the response's own `msg` is pydantic's, unchanged.
Fields are pydantic's `ctx` names."""

ERRORS: dict[str, tuple[int | None, str]] = {
    "missing": (None, "Field required"),
    "extra_forbidden": (None, "Extra inputs are not permitted"),
    "string_type": (None, "Input should be a valid string"),
    "string_too_short": (None, "Should have at least {min_length} characters"),
    "string_too_long": (None, "Should have at most {max_length} characters"),
    "string_pattern_mismatch": (None, "Should match the pattern {pattern}"),
    "too_short": (None, "Should have at least {min_length} items"),
    "too_long": (None, "Should have at most {max_length} items"),
    "int_type": (None, "Input should be a valid integer"),
    "int_parsing": (None, "Input should be a valid integer"),
    "int_from_float": (None, "Input should be a valid integer"),
    "float_type": (None, "Input should be a valid number"),
    "float_parsing": (None, "Input should be a valid number"),
    "bool_type": (None, "Input should be a valid boolean"),
    "bool_parsing": (None, "Input should be a valid boolean"),
    "uuid_type": (None, "Input should be a valid UUID"),
    "uuid_parsing": (None, "Input should be a valid UUID"),
    "greater_than": (None, "Should be greater than {gt}"),
    "greater_than_equal": (None, "Should be greater than or equal to {ge}"),
    "less_than": (None, "Should be less than {lt}"),
    "less_than_equal": (None, "Should be less than or equal to {le}"),
    "enum": (None, "Should be {expected}"),
    "literal_error": (None, "Should be {expected}"),
    "list_type": (None, "Input should be a valid list"),
    "dict_type": (None, "Input should be a valid object"),
    "model_type": (None, "Input should be a valid object"),
    "json_invalid": (None, "Invalid JSON"),
    "datetime_parsing": (None, "Input should be a valid date and time"),
}
