import assert from "node:assert/strict";
import test from "node:test";
import { extractA2uiFenceSource, isA2uiLanguage, MAX_A2UI_BYTES, parseA2uiPayload } from "./a2ui-parser.ts";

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
