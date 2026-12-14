# Task breakdown and relationship changes

1. Read the anchor description, classification and checklists, plus relevant images. Resolve existing cards and relationship types; include active columns for checkitem promotion.
2. Keep the original card as source. Treat consecutive utterances by one speaker as one discourse segment: its separate deliverables are siblings under one parent, not a chain caused by message order. Start another group only when the speaker or topic clearly changes. Separate work domains or deliverables become child cards; steps within one deliverable become checklist items. Reuse existing work.
3. Preview the entire patch with `propose_card_relationship_graph`, including created cards, edge additions/removals, checklists and promoted checkitems. Make a real tree; existing relationships may be rearranged without new cards.
4. Show changes in the graph. Send the exact reviewed plan to `apply_card_relationship_graph` with its `expected_revision` and `request_id` for native confirmation. Preview is read-only. On conflict, reread and preview again; on retry, reuse the same reviewed plan and request ID.
5. Read back affected cards, relationships, checklists and promotions. Render saved state with the preview tool. Report only confirmed outcomes; inspect unknown outcomes before retrying. A promoted item's `cardified_card` prevents duplicates.

Example: website launch and sales onboarding become sibling cards with their own checklists. Reuse an existing onboarding card; promote an independent checklist item instead of copying it.
