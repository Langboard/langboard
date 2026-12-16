# My work and review evidence

## Card work slots on native OAuth

Read the board and card first. For actual execution, use the three direct write tools with the signed-in connection and normal confirmation. Do not claim for triage, lookup, search or creation alone.

1. Call `claim_card_slot(project_uid, card_uid, holder_name)` once. Use a short public worker label. Retain the returned `work_ref` privately for this attempt. Check the current generation and expiry in `get_card_bundle` → `work_state.active_lease`. Never start on a conflict, increase the board limit (default three), or force release.
2. While this session is executing, call `heartbeat_card_slot(project_uid, card_uid, work_ref)` before expiry. Default TTL is 300 seconds (30–3600). There is no background renewal guarantee. On interruption let the server expire the lease.
3. On exit call `release_card_slot(project_uid, card_uid, work_ref, outcome)` with `completed`, `paused` or `failed`. Read the card again. Release does not complete a checklist, move a card, approve execution or submit a review.

Stop on lost access, invalid reference, expiry, generation change or uncertain result. Read current state before any retry. If ownership cannot be verified, wait for expiry. Never copy tokens or work references into chat, card content, comments or logs. A visible lease ID is not a work reference.

## Timers and evidence

`list_my_work` reads assigned active cards across readable boards. Keep its native cursor and scope.

"내가 맡을게" requests `assign_card_to_me`, preserving other assignees. "내가 진행할게" or checklist work requests `work(start)` only; add assignment only when card ownership is explicit. Resolve the exact checkitem first. `replace_active=true` explicitly pauses another running timer. Completion of a timer never proves card acceptance.

`work(record_verification)` requires the current `verification_source_change_seq` and latest record UID. Supply a decision and real source revision/environment evidence. This records review, not release approval or a card move. On conflict reread and review the changed context. Native owner checks evidence coverage; checkboxes and legacy `passed` never prove verification. Preserve unknown axes, omitted sections and native continuations.

Files: `read_card_attachment` returns one authorized file up to 8 MiB as embedded content. To attach AI-generated PNG/PDF/files and embed them inline, call `update_card(action="attachment_upload")` (which returns `url`, `inline_url`, `image_revision`, `markdown_image`, and `markdown_link`) and insert the returned `markdown_image` or `markdown_link` via `patch_card_description` or `change_card_comment`. Before deleting an attachment, `attachment_delete` checks description/comment references and returns `confirmation_required` + `impact` unless `force=true`; soft-deleted attachments can be restored via `update_card(action="attachment_restore")` preserving their original URL and comment links. A linked wiki grants no additional access. `update_card_linked_wiki(create)` preserves the source card unless `archive_original=true`; archiving still requires requester review under [completion](completion.md).
