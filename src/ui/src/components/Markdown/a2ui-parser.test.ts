import assert from "node:assert/strict";
import test from "node:test";
import {
    extractA2uiFenceSource,
    isA2uiLanguage,
    MAX_A2UI_BYTES,
    parseA2uiPayload,
    splitMarkdownAndA2uiSegments,
} from "./a2ui-parser.ts";

test("isA2uiLanguage recognizes plain and annotated a2ui tags", () => {
    assert.equal(isA2uiLanguage("a2ui"), true);
    assert.equal(isA2uiLanguage("A2UI"), true);
    assert.equal(isA2uiLanguage("a2ui title=demo"), true);
    assert.equal(isA2uiLanguage("json"), false);
    assert.equal(isA2uiLanguage(undefined), false);
});

test("extractA2uiFenceSource handles 3+ backticks, tildes, CRLF, and info metadata", () => {
    const payload = '{"surfaceUpdate":{"surfaceId":"main"}}';
    assert.equal(extractA2uiFenceSource(`\`\`\`a2ui\n${payload}\n\`\`\``), payload);
    assert.equal(extractA2uiFenceSource(`\`\`\`\`a2ui meta=1\r\n${payload}\r\n\`\`\`\``), payload);
    assert.equal(extractA2uiFenceSource(`~~~A2UI\n${payload}\n~~~`), payload);
    assert.equal(extractA2uiFenceSource("```json\n{}\n```"), null);
    assert.equal(extractA2uiFenceSource("plain text"), null);
});

test("parseA2uiPayload parses JSON and JSONL and enforces 64 KiB limit", () => {
    const single = parseA2uiPayload('[{"beginRendering":{"surfaceId":"s1"}}]');
    assert.ok(Array.isArray(single));
    assert.equal(single.length, 1);

    const jsonl = parseA2uiPayload('{"surfaceUpdate":{"surfaceId":"s1"}}\n{"beginRendering":{"surfaceId":"s1"}}');
    assert.ok(Array.isArray(jsonl));
    assert.equal(jsonl.length, 2);

    assert.throws(() => parseA2uiPayload("{invalid"), /Invalid A2UI payload/);
    assert.throws(() => parseA2uiPayload("a".repeat(MAX_A2UI_BYTES + 1)), /64 KiB/);
});

test("splitMarkdownAndA2uiSegments splits mixed markdown and multiple a2ui blocks", () => {
    const p1 = '{"createSurface":{"surfaceId":"s1"}}';
    const p2 = '{"createSurface":{"surfaceId":"s2"}}';
    const mixed = `Intro text\n\n\`\`\`a2ui\n${p1}\n\`\`\`\n\nMiddle note\n\n~~~A2UI\n${p2}\n~~~\n\nOutro`;
    const segments = splitMarkdownAndA2uiSegments(mixed);
    assert.deepEqual(segments, [
        { type: "markdown", content: "Intro text" },
        { type: "a2ui", content: p1 },
        { type: "markdown", content: "Middle note" },
        { type: "a2ui", content: p2 },
        { type: "markdown", content: "Outro" },
    ]);
    assert.deepEqual(splitMarkdownAndA2uiSegments("plain markdown"), [{ type: "markdown", content: "plain markdown" }]);
});

test("splitMarkdownAndA2uiSegments ignores a2ui fences nested inside outer markdown fences", () => {
    const nested = "````markdown\n```a2ui\n<a2ui>example</a2ui>\n```\n````";
    assert.deepEqual(splitMarkdownAndA2uiSegments(nested), [{ type: "markdown", content: nested }]);
});

test("parseA2uiPayload normalizes legacy heading Text variants (h1..h6) to body with markdown heading prefix", () => {
    const raw = JSON.stringify([
        {
            version: "1.0",
            createSurface: {
                surfaceId: "s1",
                catalogId: "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json",
                components: [
                    { id: "root", component: "Column", children: ["head", "sub"] },
                    { id: "head", component: "Text", variant: "h5", text: "**Title**" },
                    { id: "sub", component: "Text", variant: "caption", text: "Sub" },
                ],
            },
        },
    ]);
    const parsed = parseA2uiPayload(raw) as Array<{
        createSurface: { components: Array<{ id: string; variant?: string; text?: string }> };
    }>;
    assert.equal(parsed[0].createSurface.components[1].variant, "body");
    assert.equal(parsed[0].createSurface.components[1].text, "##### **Title**");
    assert.equal(parsed[0].createSurface.components[2].variant, "caption");
});
