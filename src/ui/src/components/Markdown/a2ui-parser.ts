export const MAX_A2UI_BYTES = 64 * 1024;

export const isA2uiLanguage = (language: unknown): boolean =>
    typeof language === "string" && language.trim().split(/\s+/)[0]?.toLowerCase() === "a2ui";

export function extractA2uiFenceSource(content: string): string | null {
    const trimmed = content.trim();
    const match = trimmed.match(/^(`{3,}|~{3,})a2ui(?:\s+[^\r\n]*)?\r?\n([\s\S]*?)\r?\n\1\s*$/i);
    return match?.[2] ?? null;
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
