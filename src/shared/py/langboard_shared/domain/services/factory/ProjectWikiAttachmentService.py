"""Native wiki replacement primitive with retained immutable object provenance."""

from ....core.db import SqlBuilder
from ....core.types import SafeDateTime
from ...models import ProjectWikiAttachment
from ..AttachmentIdentity import attachment_identity


def wiki_file_identity(file):
    return attachment_identity(ProjectWikiAttachment, file.storage_type, file.storage_name, file.filename)


def replace_attachment(db, documents, target, filename, content_hash, stored, *, same_content):
    """Caller holds current wiki/attachment authority and confirmation revision locks."""
    owners = db.exec(
        SqlBuilder.select.table(ProjectWikiAttachment, with_deleted=True)
        .where(*wiki_file_identity(target.file))
        .limit(2)
    ).all()
    if len(owners) != 1 or owners[0].id != target.id or target.replaced_by_id is not None:
        raise ValueError("Attachment provenance is missing or ambiguous")
    if not same_content:
        db.insert(
            ProjectWikiAttachment(
                project_wiki_id=target.project_wiki_id,
                user_id=target.user_id,
                filename=target.filename,
                file=target.file,
                content_sha256=target.content_sha256,
                order=target.order,
                replaced_by_id=target.id,
                deleted_at=SafeDateTime.now(),
            )
        )
        target.file = stored
    target.filename = filename
    target.content_sha256 = content_hash
    db.update(target)
    if not same_content:
        documents.supersede(db, target)
    return target
