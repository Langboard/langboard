import assert from "node:assert/strict";
import { extractContentBlocks } from "./contentBlockSerializer.ts";

// fenced code → code 블록
const code = extractContentBlocks("설명입니다\n\n```python\nprint('hi')\n```\n\n끝");
assert.deepEqual(
    code.map((b) => b.block_type),
    ["rich_text", "code", "rich_text"]
);
assert.equal(code[1].payload.language, "python");
assert.equal(code[1].payload.source, "print('hi')\n");
assert.ok(String(code[0].payload.text).includes("설명입니다"));

// $$Mermaid → diagram 블록 (엔진 정규화)
const diagram = extractContentBlocks("$$Mermaid\ngraph TD; A-->B\n$$");
assert.equal(diagram.length, 1);
assert.equal(diagram[0].block_type, "diagram");
assert.equal(diagram[0].payload.engine, "mermaid");
assert.equal(diagram[0].payload.view_mode, "both");

// 코드펜스 내부의 $$는 코드로 유지 (겹침 방지)
const inner = extractContentBlocks("```\n$$Mermaid\nfake\n$$\n```");
assert.equal(inner.length, 1);
assert.equal(inner[0].block_type, "code");

// 코드/다이어그램 없으면 빈 배열 (동기화 스킵 신호)
assert.equal(extractContentBlocks("그냥 텍스트만").length, 0);

// 블록 안의 백틱 세 개(JSON 한 줄 안)는 블록을 닫지 않는다
const innerTicks = extractContentBlocks('```a2ui\n[{"text":"a```b"}]\n```\n\nafter');
assert.deepEqual(
    innerTicks.map((b) => b.block_type),
    ["code", "rich_text"]
);
assert.equal(innerTicks[0].payload.language, "a2ui");
assert.equal(innerTicks[0].payload.source, '[{"text":"a```b"}]\n');
assert.equal(innerTicks[1].payload.text, "after");

// 더 긴 펜스는 같은 수 이상의 백틱 줄로만 닫힌다
const longer = extractContentBlocks("````\na ```\nb\n```\nc\n````\n\nout");
assert.deepEqual(
    longer.map((b) => b.block_type),
    ["code", "rich_text"]
);
assert.equal(longer[0].payload.source, "a ```\nb\n```\nc\n");
assert.equal(longer[1].payload.text, "out");

// 목록 항목 안에서 들여쓴 펜스도 닫힌다
const indented = extractContentBlocks("- item\n\n    ```js\n    code\n    ```\n\nafter");
assert.deepEqual(
    indented.map((b) => b.block_type),
    ["rich_text", "code", "rich_text"]
);
assert.equal(indented[1].payload.source, "    code\n");
assert.equal(indented[2].payload.text, "after");

for (const [mode, expected] of [["code", "source"], ["source", "source"], ["image", "rendered"], ["rendered", "rendered"], ["both", "both"]]) {
    const blocks = extractContentBlocks(`$$Mermaid mode="${mode}"\ngraph TD; A-->B\n$$`);
    assert.equal(blocks[0].payload.view_mode, expected);
}

console.log("contentBlockSerializer tests pass");
