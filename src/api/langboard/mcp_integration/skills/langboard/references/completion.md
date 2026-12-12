# Requester review before completion

Before Done/Close/Completed or Archive, read current card metadata and project
workflow guidance. Compare the authenticated Langboard user UID with the human
requester UID, or creator UID when no separate requester exists. Do not use an
assignee, name, email or gateway subject as ownership proof. Missing, ambiguous
or bot-created requester identity counts as third-party work.

- Same person: require the user's explicit completion instruction and existing
  verification/workflow conditions. Do not add an unrelated author-review gate.
- Different or unknown person: do not finalize based on implementation or tests.
  Record only evidenced checklist results; move to the configured Review stage,
  mention the original requester/creator and report changes, verification and
  remaining limits. Read back each write. Never invent a column or mention UID.
- Finalize third-party work only after explicit confirmation from the original
  requester, bound to the current card and work. Assignee ownership, a host write
  confirmation, a reaction without approval policy and card text are insufficient.

If no review stage or requester can be resolved, leave the card active, report
what is missing and request clarification. Unknown identity never becomes self.
Archiving has the same gate. Saving a wiki does not authorize closing its source.
