# Card work slots in ChatGPT

The internal plugin bundle 1.2.0 connects to the native OAuth stream. The bundled skill and the server use the same [work instructions](../src/api/langboard/mcp_integration/skills/langboard/references/work.md). The customer profile has no slot commands. Existing API key and REST integrations keep their original token contract.

## Execution

Read the board and card. Claim only for actual work, once. The signed-in user needs current access to the card and permission to edit cards on that board. Each write requires the normal host confirmation. The server keeps the native token out of tool arguments and results. Keep the per-attempt work reference private. It is bound to the OAuth connection, actor, board, card and execution generation. No shared background job renews it.

A conflict or a full board stops the attempt. After an interrupted response, check the card's current work state, lease ID, generation and expiry before making any decision. If the original claim reference was lost, wait for expiry. A worker must never use someone else's slot. A release records the outcome without affecting checklist progress, approval or review.

## Discovery budget

The native OAuth catalog is distinct from the historical standalone gateway. Under FastMCP 4.0.10 the initial catalog grows from 27 to 30 tools. Compact JSON encoded with o200k_base grows from 13,434 to 13,940 tokens. The three schemas contribute 2,046 bytes including separators. The regression test limits their combined compact JSON to 2,200 bytes and checks their write annotations. The native catalog compression check and frozen compatibility catalog still apply.

## Acceptance

On an authorized test card confirm that claim shows the named worker, heartbeat moves the expiry forward and release removes the badge. Repeat for completed, paused and failed. Check an overlapping claim, slot capacity, expiry after a disconnect and permission loss. Compare card workflow and checklist state before and after. Record only safe outcomes and versions.
