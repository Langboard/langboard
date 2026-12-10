export const MAX_A2UI_BYTES = 64 * 1024;

export type TMarkdownA2uiSegment = { type: "markdown"; content: string } | { type: "a2ui"; content: string };

export const DEFAULT_A2UI_TEMPLATE = JSON.stringify(
    [
        {
            version: "1.0",
            createSurface: {
                surfaceId: "comment-card",
                catalogId: "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json",
                components: [
                    { id: "root", component: "Column", children: ["title", "body"] },
                    { id: "title", component: "Text", text: "**상태 요약**", variant: "body" },
                    { id: "body", component: "Text", text: "여기에 A2UI 내용을 입력하세요.", variant: "caption" },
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

const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})([^\r\n]*)$/;

export function splitMarkdownAndA2uiSegments(content: string): TMarkdownA2uiSegment[] {
    const lines = content.split(/\r?\n/);
    const segments: TMarkdownA2uiSegment[] = [];
    let markdownLines: string[] = [];
    let activeFenceChar = "";
    let activeFenceLen = 0;
    let activeIsA2ui = false;
    let a2uiLines: string[] = [];

    const flushMarkdown = () => {
        const text = markdownLines.join("\n").trim();
        if (text.length > 0) {
            segments.push({ type: "markdown", content: text });
        }
        markdownLines = [];
    };

    for (const line of lines) {
        if (!activeFenceChar) {
            const openMatch = line.match(FENCE_OPEN_RE);
            if (openMatch) {
                const fence = openMatch[1];
                const info = openMatch[2].trim();
                activeFenceChar = fence[0];
                activeFenceLen = fence.length;
                if (isA2uiLanguage(info)) {
                    flushMarkdown();
                    activeIsA2ui = true;
                    a2uiLines = [];
                } else {
                    activeIsA2ui = false;
                    markdownLines.push(line);
                }
                continue;
            }
            markdownLines.push(line);
            continue;
        }

        const closeRe = new RegExp(`^ {0,3}${activeFenceChar}{${activeFenceLen},}[ \\t]*$`);
        if (closeRe.test(line)) {
            if (activeIsA2ui) {
                segments.push({ type: "a2ui", content: a2uiLines.join("\n") });
                a2uiLines = [];
            } else {
                markdownLines.push(line);
            }
            activeFenceChar = "";
            activeFenceLen = 0;
            activeIsA2ui = false;
            continue;
        }

        if (activeIsA2ui) {
            a2uiLines.push(line);
        } else {
            markdownLines.push(line);
        }
    }

    if (activeFenceChar && activeIsA2ui) {
        markdownLines.push(`${activeFenceChar.repeat(activeFenceLen)}a2ui`, ...a2uiLines);
    }
    flushMarkdown();

    if (segments.length === 0) {
        return [{ type: "markdown", content }];
    }
    return segments;
}

const HEADING_VARIANT_PREFIX: Record<string, string> = {
    h1: "# ",
    h2: "## ",
    h3: "### ",
    h4: "#### ",
    h5: "##### ",
    h6: "###### ",
};

function normalizeA2uiComponent(raw: unknown): unknown {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
        return raw;
    }
    const comp = { ...(raw as Record<string, unknown>) };
    if (comp.component === "Text" && typeof comp.variant === "string") {
        const lower = comp.variant.trim().toLowerCase();
        if (lower !== "body" && lower !== "caption") {
            const prefix = HEADING_VARIANT_PREFIX[lower];
            comp.variant = "body";
            if (prefix && typeof comp.text === "string" && !/^\s*#{1,6}\s/.test(comp.text)) {
                comp.text = `${prefix}${comp.text}`;
            }
        }
    }
    return comp;
}

export function normalizeA2uiPayload(payload: unknown): unknown {
    const messages = Array.isArray(payload) ? payload : [payload];
    const normalized = messages.map((entry) => {
        if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
            return entry;
        }
        const msg = { ...(entry as Record<string, unknown>) };
        for (const opKey of ["createSurface", "updateComponents"] as const) {
            const op = msg[opKey];
            if (op && typeof op === "object" && !Array.isArray(op)) {
                const opObj = { ...(op as Record<string, unknown>) };
                if (Array.isArray(opObj.components)) {
                    opObj.components = opObj.components.map(normalizeA2uiComponent);
                }
                msg[opKey] = opObj;
            }
        }
        return msg;
    });
    return Array.isArray(payload) ? normalized : normalized[0];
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
        return normalizeA2uiPayload(JSON.parse(trimmed));
    } catch {
        const lines = trimmed
            .split(/\r?\n/)
            .map((line) => line.trim())
            .filter(Boolean);
        if (lines.length > 1) {
            const parsedLines = lines.map((line) => JSON.parse(line) as unknown);
            if (parsedLines.every((entry) => entry !== null && typeof entry === "object" && !Array.isArray(entry))) {
                return normalizeA2uiPayload(parsedLines);
            }
        }
        throw new Error("Invalid A2UI payload");
    }
}
