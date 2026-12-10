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
4. Every `createSurface` needs a unique `surfaceId`, a `components` list containing a `"root"` component, and **zero dangling child IDs** (every ID referenced in `children` or `child` must exist in `components`).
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
        { "id": "kpi1", "component": "Card", "child": "kpi1-col" },
        { "id": "kpi1-col", "component": "Column", "children": ["kpi1-l", "kpi1-v"] },
        { "id": "kpi1-l", "component": "Text", "variant": "caption", "text": "Status" },
        { "id": "kpi1-v", "component": "Text", "variant": "body", "text": "**In Progress**" },
        { "id": "kpi2", "component": "Card", "child": "kpi2-col" },
        { "id": "kpi2-col", "component": "Column", "children": ["kpi2-l", "kpi2-v"] },
        { "id": "kpi2-l", "component": "Text", "variant": "caption", "text": "Scope" },
        { "id": "kpi2-v", "component": "Text", "variant": "body", "text": "**API + UI**" },
        { "id": "kpi3", "component": "Card", "child": "kpi3-col" },
        { "id": "kpi3-col", "component": "Column", "children": ["kpi3-l", "kpi3-v"] },
        { "id": "kpi3-l", "component": "Text", "variant": "caption", "text": "Risk" },
        { "id": "kpi3-v", "component": "Text", "variant": "body", "text": "**Low**" },
        { "id": "divider", "component": "Divider" },
        { "id": "details", "component": "Row", "children": ["scope-card", "criteria-card"] },
        { "id": "scope-card", "component": "Card", "child": "scope-col" },
        { "id": "scope-col", "component": "Column", "children": ["scope-h", "scope-b"] },
        { "id": "scope-h", "component": "Text", "variant": "body", "text": "**Key Decisions**" },
        { "id": "scope-b", "component": "Text", "variant": "body", "text": "- Decision 1\n- Decision 2" },
        { "id": "criteria-card", "component": "Card", "child": "criteria-col" },
        { "id": "criteria-col", "component": "Column", "children": ["criteria-h", "criteria-b"] },
        { "id": "criteria-h", "component": "Text", "variant": "body", "text": "**Acceptance Criteria**" },
        { "id": "criteria-b", "component": "Text", "variant": "body", "text": "- Criterion 1\n- Criterion 2" }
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
