from collections.abc import Iterator
from contextlib import contextmanager
from unittest.mock import MagicMock
import pytest
from langboard_shared.core.db import DbSession
from langboard_shared.infrastructure.repositories.factory.CardRepository import CardRepository
from langboard_shared.infrastructure.repositories.factory.CheckitemRepository import CheckitemRepository


@pytest.mark.parametrize(
    ("repository", "parent_field"),
    [(CardRepository, "project_column_id"), (CheckitemRepository, "checklist_id")],
)
def test_move_persists_destination_parent_and_order(
    monkeypatch: pytest.MonkeyPatch,
    repository: type[CardRepository] | type[CheckitemRepository],
    parent_field: str,
) -> None:
    db = MagicMock()

    @contextmanager
    def use(readonly: bool) -> Iterator[MagicMock]:
        assert not readonly
        yield db

    monkeypatch.setattr(DbSession, "use", use)

    repository(lambda _: None, lambda _: None).update_row_order(11, 21, 1, 0, 22)

    assert db.exec.call_count == 3
    old_parent_update = db.exec.call_args_list[0].args[0]
    assert '"order" >' in str(old_parent_update)
    final_update = db.exec.call_args_list[-1].args[0]
    values = final_update.compile().params
    assert values["order"] == 0
    assert values[parent_field] == 22


@pytest.mark.parametrize("repository", [CardRepository, CheckitemRepository])
def test_same_parent_reorder_does_not_move_parent(
    monkeypatch: pytest.MonkeyPatch, repository: type[CardRepository] | type[CheckitemRepository]
) -> None:
    db = MagicMock()

    @contextmanager
    def use(readonly: bool) -> Iterator[MagicMock]:
        assert not readonly
        yield db

    monkeypatch.setattr(DbSession, "use", use)

    repository(lambda _: None, lambda _: None).update_row_order(11, 21, 1, 0, 21)

    assert db.exec.call_count == 2
    values = db.exec.call_args_list[-1].args[0].compile().params
    assert values["order"] == 0
    assert "checklist_id" not in values
    assert "project_column_id" not in values


def test_card_checkitems_are_read_in_order(monkeypatch: pytest.MonkeyPatch) -> None:
    db = MagicMock()

    @contextmanager
    def use(readonly: bool) -> Iterator[MagicMock]:
        assert readonly
        yield db

    monkeypatch.setattr(DbSession, "use", use)

    CheckitemRepository(lambda _: None, lambda _: None).get_all_by_card(11)

    query = db.exec.call_args.args[0]
    order_by = [str(column) for column in query._order_by_clauses]
    assert order_by == ['checkitem."order" ASC', "checkitem.id ASC"]


def test_next_order_repairs_duplicate_ranks_without_touching_other_rows(board):
    from langboard_shared.core.db.DbEngine import DbEngine
    from langboard_shared.core.types import SafeDateTime
    from langboard_shared.domain.models import ProjectColumn
    from langboard_shared.helpers import InfraHelper
    from sqlalchemy import select
    from sqlalchemy.orm import Session

    engine = DbEngine.get_main_engine()
    with Session(engine) as session:
        for col, rank in zip(board[5], [0, 0, 3], strict=True):
            col.order = rank
            session.add(col)
        for uid, parent, rank in [(43, 11, 9), (44, 10, 0), (45, 10, 8)]:
            session.add(
                ProjectColumn(
                    id=uid,
                    project_id=parent,
                    name=str(uid),
                    order=rank,
                    is_archive=uid == 45,
                    deleted_at=SafeDateTime.now() if uid == 44 else None,
                )
            )
        session.commit()
    with DbSession.atomic():
        for _ in range(2):
            assert InfraHelper.get_next_order(ProjectColumn, "project_id", 10, {"is_archive": False}) == 3
        assert InfraHelper.get_next_order(ProjectColumn, "project_id", 99) == 0
    with Session(engine) as session:
        assert session.scalars(select(ProjectColumn.order).order_by(ProjectColumn.id)).all() == [0, 1, 2, 9, 0, 8]
