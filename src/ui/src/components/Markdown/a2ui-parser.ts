export const MAX_A2UI_BYTES = 64 * 1024;

export type TMarkdownA2uiSegment = { type: "markdown"; content: string } | { type: "a2ui"; content: string };

export const DEFAULT_A2UI_TEMPLATE = JSON.stringify(
    [
        {
            version: "v0.9",
            createSurface: {
                surfaceId: "comment-card",
                catalogId: "https://a2ui.org/specification/v0_9/basic_catalog.json",
            },
        },
        {
            version: "v0.9",
            updateComponents: {
                surfaceId: "comment-card",
                components: [
                    { id: "root", component: "Column", children: ["title", "body"] },
                    { id: "title", component: "Text", text: "상태 요약", usageHint: "h3" },
                    { id: "body", component: "Text", text: "여기에 A2UI 내용을 입력하세요." },
                ],
            },
        },
    ],
    null,
    2,
);

export const isA2uiLanguage = (language: unknown): boolean =>
    typeof language === "string" && language.trim().split(/\s+/)[0]?.toLowerCase() === "a2ui";

export function extractA2uiFenceSource(content: string): string | null {
    const trimmed = content.trim();
    const match = trimmed.match(/^(`{3,}|~{3,})a2ui(?:\s+[^\r\n]*)?\r?\n([\s\S]*?)\r?\n\1\s*$/i);
    return match?.[2] ?? null;
}

const A2UI_FENCE_GLOBAL_RE = /(^|\r?\n)(`{3,}|~{3,})a2ui(?:\s+[^\r\n]*)?\r?\n([\s\S]*?)\r?\n\2[ \t]*(?=\r?\n|$)/gi;

export function splitMarkdownAndA2uiSegments(content: string): TMarkdownA2uiSegment[] {
    const segments: TMarkdownA2uiSegment[] = [];
    let lastIndex = 0;
    A2UI_FENCE_GLOBAL_RE.lastIndex = 0;

    for (const match of content.matchAll(A2UI_FENCE_GLOBAL_RE)) {
        const matchStart = (match.index ?? 0) + (match[1]?.length ?? 0);
        const matchEnd = (match.index ?? 0) + match[0].length;
        const before = content.slice(lastIndex, matchStart);
        if (before.trim().length > 0) {
            segments.push({ type: "markdown", content: before.trim() });
        }
        segments.push({ type: "a2ui", content: match[3] ?? "" });
        lastIndex = matchEnd;
    }

    if (segments.length === 0) {
        return [{ type: "markdown", content }];
    }

    const tail = content.slice(lastIndex);
    if (tail.trim().length > 0) {
        segments.push({ type: "markdown", content: tail.trim() });
    }
    return segments;
}

export function parseA2uiPayload(code: string, maxBytes: number = MAX_A2UI_BYTES): unknown {
    if (new TextEncoder().encode(code).byteLength > maxBytes) {
        throw new Error("A2UI section exceeds the 64 KiB limit");
    }

    const trimmed = code.trim();
    if (!trimmed) {
        throw new Error("Empty A2UI payload");
    }

    try {
        return JSON.parse(trimmed);
    } catch {
        const lines = trimmed
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter(Boolean);
        if (lines.length > 1) {
            const parsedLines = lines.map((line) => JSON.parse(line) as unknown);
            if (parsedLines.every((entry) => entry !== null && typeof entry === "object" && !Array.isArray(entry))) {
                return parsedLines;
            }
        }
        throw new Error("Invalid A2UI payload");
    }
}
