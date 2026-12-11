# LangboardQL (Read-Only Graph Query)

Use `query_langboard` when you need filtered card lists, workflow/blocker states, or 1–2 hop relationship traversal in a single batched round trip. Select only the fields you need to minimize tokens and latency.

## When to use

- **Use `query_langboard`**: multi-card filtering (`workflowStages`, `priorities`, `blockerState`, `assignedTo`, `labelUids`, `search`), blocker/dependency chains (`relationships`), cross-board personal queue (`myWork`), or compact status tables.
- **Use `get_card_bundle`**: full single-card editing context (exact description revision, full comments, attachments, checklists for mutation).
- **Use write tools** (`create_card`, `update_card`, `patch_card_description`, `change_card_comment`, `change_card_checklist`): all mutations. LangboardQL v1 is strictly read-only.

## Roots & schema summary

| Root | Arguments | Returns |
| --- | --- | --- |
| `board` | `boardUid: ID!` | `{ uid title columns { uid name workflowStage order isArchive } }` |
| `card` | `boardUid: ID!, cardUid: ID!` | `Card` (or `null` if hidden/missing) |
| `cards` | `boardUid: ID!, filter: CardFilter, first: Int = 20, after: String` | `{ pageInfo { endCursor hasNextPage totalCount } nodes { ...Card } }` |
| `myWork` | `filter: CardFilter, first: Int = 20, after: String` | `{ pageInfo { endCursor hasNextPage totalCount } nodes { ...Card } }` |

**`CardFilter`**: `assignedTo` (`"ME"` or UID list), `workflowStages` (`["request", "in_progress", "check", "done"]`), `priorities` (`["P0", "P1"]`), `blockerState` (`BLOCKED` | `NEEDS_APPROVAL` | `CLEAR`), `includeClosed` (default `false`), `includeArchived` (default `false`), `labelUids`, `search`.

**`Card` fields**: `uid`, `boardUid`, `title`, `priority`, `order`, `visibility`, `nextAction`, `deadlineAt`, `createdAt`, `updatedAt`, `archivedAt`, `url`, `description(maxLength: 1200)`, `column { uid name workflowStage order isArchive }`, `assignees { uid name }`, `labels { uid name color }`, `checklistProgress { total completed started paused }`, `workState { workflowStage completed blockerState directBlockerUids verificationState executionState materialKind lifecycle reasonCodes }`, `relationships(types, direction, depth) { hop direction semantic relationName affectsReadiness viaCardUid card { ... } }`.

## Copy-paste patterns

### 1. Compact board triage (minimal tokens)
```graphql
query ($boardUid: ID!) {
  cards(boardUid: $boardUid, filter: { priorities: ["P0", "P1"] }, first: 15) {
    pageInfo { hasNextPage endCursor totalCount }
    nodes {
      uid title priority url
      column { name workflowStage }
      assignees { name }
      workState { blockerState }
    }
  }
}
```

### 2. Blocked work + 2-hop blocking prerequisites
Only `blocks` relationships affect blocker/readiness state; `references` and `contains` do not.
```graphql
query ($boardUid: ID!) {
  cards(boardUid: $boardUid, filter: { blockerState: BLOCKED }, first: 10) {
    nodes {
      uid title priority
      workState { workflowStage blockerState directBlockerUids }
      relationships(types: ["blocks"], direction: INCOMING, depth: 2) {
        hop semantic viaCardUid
        card { uid title priority workState { workflowStage completed } }
      }
    }
  }
}
```

### 3. Cross-board personal queue (`myWork`)
```graphql
{
  myWork(filter: { includeClosed: false }, first: 15) {
    pageInfo { totalCount hasNextPage }
    nodes {
      uid boardUid title priority deadlineAt url
      column { name workflowStage }
      checklistProgress { completed total }
      workState { blockerState }
    }
  }
}
```

## Guardrails & performance tips

- **Hard limits**: read-only, max query depth `4`, max `first` `25`, max `relationships.depth` `2`, max complexity `200`, max response size `32 KB`.
- **Omit `description` in list queries** unless explicitly needed; keep `first` small (`10`–`15`) when including `relationships`.
- **Permissions**: every root and nested relationship enforces native visibility (`PRIVATE` / `INTERNAL` / `SHARED` and external customer scope). Hidden cards are omitted silently.
- **Workflow stages**: filter by `workflowStages` / `workState.workflowStage`, never by display column names.
