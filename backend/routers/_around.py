"""What is around one record (#754). A read that may be asked for one record
builds its answer with the same code either way: here the whole scope is
loaded at the start, or only what the answer turns out to need."""

from typing import Any, Iterable, Optional
from uuid import UUID

from sqlmodel import Session

from db_types import ids_in, select_rows
from dependencies import RequestContext
from routers._scope import scope_list


class ById(dict[UUID, Any]):
    """The scope's rows of one table, by id. All of them, or with `whole` off
    the ones `need` has been asked for: it is called before the rows are read,
    and does nothing where they are all there. One that isn't in it is hidden
    or gone, whichever of the two ways it was loaded."""

    def __init__(self, session: Session, ctx: RequestContext, model: type, *where: Any, whole: bool):
        super().__init__()
        self._session, self._whole, self._asked = session, whole, set()
        self._rows = scope_list(select_rows(model), model, ctx).where(*where)
        self._id = model.id
        if whole:
            self._add(self._rows)

    def _add(self, stmt: Any) -> set[UUID]:
        rows = self._session.exec(stmt).all()
        self.update((row.id, row) for row in rows)
        return {row.id for row in rows}

    def need(self, ids: Iterable[Optional[UUID]]) -> None:
        missing = set() if self._whole else set(ids) - self._asked - self.keys() - {None}
        if missing:
            self._asked |= missing
            self._add(self._rows.where(ids_in(self._session, self._id, missing)))

    def find(self, *where: Any) -> set[UUID]:
        """Reads the rows that answer a condition, and says which ones."""
        return self._add(self._rows.where(*where))
