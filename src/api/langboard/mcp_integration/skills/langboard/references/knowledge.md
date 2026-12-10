# Permission-scoped wiki knowledge

- `list_project_wikis(query=...)` returns readable wikis sorted by project `order` (including each wiki's 0-based `order`) and performs literal search. To reorder a wiki page across the project without losing UID/URL/history, call `update_wiki(action="reorder", order=N)`. Snippets are not full documents. Use `read_wiki(view="content")` for exact Markdown and current revision; follow `next_cursor`. If revision changes while paging, restart instead of mixing versions.
- `read_wiki(view="history")` lists up to 50 history entries. Choose a returned revision for `view="revision"`, with its UID and `side="before"|"after"`. Respect `content_sides`; missing snapshots or pending asynchronous history must not be invented. Historical reads still require current access.

For “archive this card and save useful knowledge”:

1. Read relevant card content and needed images; inspect the destination wiki. Preserve exact addresses, URLs, values, rules and the verified source-card link, not just a vague summary.
2. Show the destination and proposed contribution. Reuse an appropriate page. Confirm audience expansion when copying private information into a project-visible wiki.
3. Prefer revision-bound `append`; use exact `patch` for corrections. Use `replace` only for an explicitly reviewed initialization, clear, or full rewrite. Create a wiki only when a new page is intended. Never replace one merely to add a summary.
4. Apply [requester review](completion.md), then read back the save before separately invoking `update_card(action="archive")`. A failed save/readback leaves the card active. If archive fails, report both states; do not append again.

Archive is not delete. Preserve the source card, attachments, comments and wiki history. A timeout is an unknown outcome, not permission to repeat a write.

For an accidental wiki, read its UID and revision, show the target, then use `update_wiki(action="delete")`. Never delete by title. A changed revision requires review again.
