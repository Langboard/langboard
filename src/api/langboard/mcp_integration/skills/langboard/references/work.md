# My work and review evidence

`list_my_work` reads assigned active cards across readable boards. Keep its native cursor and scope.

"내가 맡을게" requests `assign_card_to_me`, preserving other assignees. "내가 진행할게" or checklist work requests `work(start)` only; add assignment only when card ownership is explicit. Resolve the exact checkitem first. `replace_active=true` explicitly pauses another running timer. Completion of a timer never proves card acceptance.

`work(record_verification)` requires the current `verification_source_change_seq` and latest record UID. Supply a decision and real source revision/environment evidence. This records review, not release approval or a card move. On conflict reread and review the changed context. Native owner checks evidence coverage; checkboxes and legacy `passed` never prove verification. Preserve unknown axes, omitted sections and native continuations.

Files: `read_card_attachment` returns one authorized file up to 8 MiB as embedded content. A linked wiki grants no additional access. `update_card_linked_wiki(create)` preserves the source card unless `archive_original=true`; archiving still requires requester review under [completion](completion.md).
