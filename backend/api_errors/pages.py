"""Documentation pages (#639)."""

ERRORS: dict[str, tuple[int, str]] = {
    "page_title_required": (422, "A page needs a title"),
    "page_link_invalid": (
        422,
        "'{link}' is not a link to a record: it is ipmaze:<kind>/<id>, with the record's id",
    ),
    "page_changed": (409, "The page was changed since you opened it"),
    "pages_full": (409, "The pages of one workspace hold {max} characters at most, together"),
}
