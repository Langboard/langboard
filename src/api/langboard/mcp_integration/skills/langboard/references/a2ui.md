# A2UI-First Authoring Guide (Langboard)

Langboard natively renders **A2UI v1.0** (`basicCatalog`) fenced blocks (```` ```a2ui ````) inside **card descriptions**, **card comments**, and **project wikis**.

## Default Authoring Policy

- **Prefer A2UI by default** whenever creating or rewriting a card description, structured progress/review comment, or wiki page (overviews, status dashboards, milestone trackers, architecture/spec briefs, decision matrices, runbooks, guides).
- Use plain Markdown **only** for trivial 1-line notes, raw code snippets, or when the user explicitly requests plain text.
- **Never duplicate actionable tasks inside A2UI** — keep tasks in native checklists (`change_card_checklist`), and use A2UI for visual hierarchy, KPIs, context, decisions, and scannable cards.
- You may mix short Markdown headings/paragraphs with one or more ```` ```a2ui ```` blocks in the same card or wiki.

## Valid A2UI v1.0 Contract

1. Wrap valid **JSON array** (or JSONL) inside a fenced block with language `a2ui`.
2. Keep each block under **64 KiB**.
3. Use `version: "1.0"` and `catalogId: "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json"`.
4. Every `createSurface` needs a unique `surfaceId`, a `components` list containing a `"root"` component, **valid UAX #31 component IDs** (letters, digits, underscores `_` only — **NO hyphens `-`**), and **zero dangling child IDs** (every ID referenced in `children` or `child` must exist in `components`).
5. Supported `basicCatalog` components: `Column`, `Row`, `Card`, `Text` (`variant`: `"body"` or `"caption"` ONLY — use Markdown `### Heading` or `**bold**` inside `text` for headings; do NOT use `"h1"`..`"h5"`), `Divider`, `Tabs`, `List`, `Icon`, `Image`, `Button`.

## Template 1: Task / Project Overview Card (Recommended Default)

````markdown
```a2ui
[
  {
    "version": "1.0",
    "createSurface": {
      "surfaceId": "card-overview",
      "catalogId": "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json",
      "components": [
        { "id": "root", "component": "Column", "children": ["header", "metrics", "divider", "details"] },
        { "id": "header", "component": "Column", "children": ["title", "summary"] },
        { "id": "title", "component": "Text", "variant": "body", "text": "### **Objective / Summary**" },
        { "id": "summary", "component": "Text", "variant": "body", "text": "Concise 1-2 line context and target outcome." },
        { "id": "metrics", "component": "Row", "children": ["kpi1", "kpi2", "kpi3"] },
        { "id": "kpi1", "component": "Card", "child": "kpi1_col" },
        { "id": "kpi1_col", "component": "Column", "children": ["kpi1_l", "kpi1_v"] },
        { "id": "kpi1_l", "component": "Text", "variant": "caption", "text": "Status" },
        { "id": "kpi1_v", "component": "Text", "variant": "body", "text": "**In Progress**" },
        { "id": "kpi2", "component": "Card", "child": "kpi2_col" },
        { "id": "kpi2_col", "component": "Column", "children": ["kpi2_l", "kpi2_v"] },
        { "id": "kpi2_l", "component": "Text", "variant": "caption", "text": "Scope" },
        { "id": "kpi2_v", "component": "Text", "variant": "body", "text": "**API + UI**" },
        { "id": "kpi3", "component": "Card", "child": "kpi3_col" },
        { "id": "kpi3_col", "component": "Column", "children": ["kpi3_l", "kpi3_v"] },
        { "id": "kpi3_l", "component": "Text", "variant": "caption", "text": "Risk" },
        { "id": "kpi3_v", "component": "Text", "variant": "body", "text": "**Low**" },
        { "id": "divider", "component": "Divider" },
        { "id": "details", "component": "Row", "children": ["scope_card", "criteria_card"] },
        { "id": "scope_card", "component": "Card", "child": "scope_col" },
        { "id": "scope_col", "component": "Column", "children": ["scope_h", "scope_b"] },
        { "id": "scope_h", "component": "Text", "variant": "body", "text": "**Key Decisions**" },
        { "id": "scope_b", "component": "Text", "variant": "body", "text": "- Decision 1\n- Decision 2" },
        { "id": "criteria_card", "component": "Card", "child": "criteria_col" },
        { "id": "criteria_col", "component": "Column", "children": ["criteria_h", "criteria_b"] },
        { "id": "criteria_h", "component": "Text", "variant": "body", "text": "**Acceptance Criteria**" },
        { "id": "criteria_b", "component": "Text", "variant": "body", "text": "- Criterion 1\n- Criterion 2" }
      ]
    }
  }
]
```
````

## Template 2: Compact Status / Review Comment

````markdown
```a2ui
[
  {
    "version": "1.0",
    "createSurface": {
      "surfaceId": "status-update",
      "catalogId": "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json",
      "components": [
        { "id": "root", "component": "Card", "child": "body" },
        { "id": "body", "component": "Column", "children": ["head", "row", "note"] },
        { "id": "head", "component": "Text", "variant": "body", "text": "**Verification Summary**" },
        { "id": "row", "component": "Row", "children": ["c1", "c2"] },
        { "id": "c1", "component": "Text", "variant": "caption", "text": "**Build:** Passed" },
        { "id": "c2", "component": "Text", "variant": "caption", "text": "**Tests:** 12/12 passed" },
        { "id": "note", "component": "Text", "variant": "body", "text": "Key finding or next step." }
      ]
    }
  }
]
```
````

## Pitfalls to Avoid

- Do **not** output invalid/trailing-comma JSON or unescaped newlines inside JSON strings (use `\n`).
- Do **not** omit `"root"` or reference component IDs that are not defined in `components`.
- Do **not** put secret plaintext in A2UI blocks — use masked `[name](secret://ref/...)` links instead.
