import type { Value, TRange } from "platejs";

export interface WikiSelectionEditor {
    children: Value;
    selection: TRange | null;
    api: { markdown: { serialize: (options?: { value: Value }) => string } };
}
export interface WikiSecretSelection {
    start_utf16: number;
    end_utf16: number;
}

function isValidUtf16Boundary(text: string, offset: number): boolean {
    return offset === 0 || offset === text.length || !(/[\uD800-\uDBFF]/.test(text[offset - 1]) && /[\uDC00-\uDFFF]/.test(text[offset]));
}

function isSupportedSelectedSpan(selectedText: string): boolean {
    if (!selectedText) return false;
    if (/[\n\r]/.test(selectedText) || selectedText.includes("secret://")) return false;
    if (/[\r[\]`|~<>\\]/.test(selectedText)) return false;
    if (/^\s*(?:#{1,6} |>|~~~|---)/.test(selectedText)) return false;
    if ((selectedText.startsWith("**") && selectedText.endsWith("**")) || (selectedText.startsWith("__") && selectedText.endsWith("__"))) {
        return false;
    }
    return true;
}

function getNodeAtPath(children: Value, path: number[]): unknown {
    let current: unknown = { children };
    for (const idx of path) {
        if (!current || typeof current !== "object" || !Array.isArray((current as { children?: unknown[] }).children)) {
            return null;
        }
        current = (current as { children: unknown[] }).children[idx];
    }
    return current;
}

/**
 * Map a literal single-line text selection (from either the editor or read-only viewer)
 * to exact UTF-16 Markdown offsets accepted by the backend secret-selection contract.
 */
export function mapViewerTextSelection(
    selectedText: string,
    source: string,
    context?: { before?: string; after?: string }
): WikiSecretSelection | null {
    if (!selectedText || !source) return null;
    if (!isSupportedSelectedSpan(selectedText)) return null;

    const secretMaskRanges: Array<[number, number]> = [];
    for (const match of source.matchAll(/\[[^\]\n]*\]\(secret:\/\/[^)\n]*\)/g)) {
        if (typeof match.index === "number") {
            secretMaskRanges.push([match.index, match.index + match[0].length]);
        }
    }

    const candidates: WikiSecretSelection[] = [];
    let searchFrom = 0;
    while (searchFrom <= source.length - selectedText.length) {
        const idx = source.indexOf(selectedText, searchFrom);
        if (idx < 0) break;
        const end = idx + selectedText.length;
        searchFrom = idx + 1;

        if (!isValidUtf16Boundary(source, idx) || !isValidUtf16Boundary(source, end)) continue;
        if (secretMaskRanges.some(([ms, me]) => idx < me && end > ms)) continue;

        const lineStart = idx === 0 ? 0 : source.lastIndexOf("\n", idx - 1) + 1;
        const rawLineEnd = source.indexOf("\n", end);
        const lineEnd = rawLineEnd < 0 ? source.length : rawLineEnd;
        const line = source.slice(lineStart, lineEnd);
        if (line.includes("\r") || /^ {0,3}#{1,6}(?:[ \t]|$)/.test(line)) continue;
        // Literal text alongside formatting is safe only outside the formatted span.
        const overlapsFormatting = Array.from(line.matchAll(/(\*{1,3}|_{1,3})(?=\S)(.+?)\1/g)).some(
            (match) => idx < lineStart + match.index + match[0].length && end > lineStart + match.index
        );
        if (overlapsFormatting) continue;

        candidates.push({ start_utf16: idx, end_utf16: end });
    }

    if (candidates.length === 0) return null;
    if (candidates.length === 1) return candidates[0];

    const beforeCtx = (context?.before ?? "").slice(-32);
    const afterCtx = (context?.after ?? "").slice(0, 32);
    if (!beforeCtx && !afterCtx) return null;

    const narrowed = candidates.filter(({ start_utf16, end_utf16 }) => {
        const lineStart = source.lastIndexOf("\n", start_utf16 - 1) + 1;
        const rawLineEnd = source.indexOf("\n", end_utf16);
        const lineEnd = rawLineEnd < 0 ? source.length : rawLineEnd;
        const actualBefore = source.slice(lineStart, start_utf16);
        const actualAfter = source.slice(end_utf16, lineEnd);
        const beforeOk = !beforeCtx || actualBefore.endsWith(beforeCtx);
        const afterOk = !afterCtx || actualAfter.startsWith(afterCtx);
        return beforeOk && afterOk;
    });

    return narrowed.length === 1 ? narrowed[0] : null;
}

/** Map a literal text leaf selection (paragraph, table cell, list item, etc.) to exact Markdown UTF-16 offsets. */
export function mapWikiSecretSelection(editor: WikiSelectionEditor, source: string): WikiSecretSelection | null {
    const range = editor.selection;
    if (!range || JSON.stringify(range.anchor.path) !== JSON.stringify(range.focus.path)) return null;
    const path = range.anchor.path;
    const leaf = getNodeAtPath(editor.children, path) as { text?: unknown } | null;
    if (!leaf || typeof leaf.text !== "string" || Object.keys(leaf).some((key) => key !== "text")) return null;

    const text = leaf.text;
    const start = Math.min(range.anchor.offset, range.focus.offset);
    const end = Math.max(range.anchor.offset, range.focus.offset);
    if (
        !Number.isInteger(start) ||
        !Number.isInteger(end) ||
        start < 0 ||
        end > text.length ||
        start >= end ||
        !isValidUtf16Boundary(text, start) ||
        !isValidUtf16Boundary(text, end)
    ) {
        return null;
    }

    const selectedText = text.slice(start, end);
    if (!isSupportedSelectedSpan(selectedText)) return null;

    // Fast exact-round-trip path for simple top-level plain paragraphs (preserves strict offset guarantees).
    if (path.length === 2) {
        const block = editor.children[path[0]];
        if (
            block &&
            block.type === "p" &&
            block.children.length === 1 &&
            path[1] === 0 &&
            !/[\n\r\\`*_[\]<>~|]/.test(text) &&
            !/^\s*(?:[#>+-]|\d+[.)])(?:\s|$)/.test(text)
        ) {
            const token = `WIKISELECTION${crypto.randomUUID().replaceAll("-", "")}`;
            const begin = `${token}BEGIN`;
            const finish = `${token}END`;
            if (!source.includes(token)) {
                const value = structuredClone(editor.children);
                value[path[0]].children[0].text = text.slice(0, start) + begin + selectedText + finish + text.slice(end);
                try {
                    const original = editor.api.markdown.serialize({ value: structuredClone(editor.children) });
                    const marked = editor.api.markdown.serialize({ value });
                    const terminal = original === source ? "" : original === `${source}\n` ? "\n" : null;
                    if (terminal !== null && (!terminal || marked.endsWith(terminal))) {
                        const serialized = terminal ? marked.slice(0, -1) : marked;
                        if (serialized.split(begin).length === 2 && serialized.split(finish).length === 2) {
                            const start_utf16 = serialized.indexOf(begin);
                            const end_utf16 = serialized.indexOf(finish) - begin.length;
                            if (end_utf16 > start_utf16 && serialized.replace(begin, "").replace(finish, "") === source) {
                                return { start_utf16, end_utf16 };
                            }
                        }
                    }
                } catch {
                    return null;
                }
            }
            return null;
        }
    }

    // Context-based matching for table cells, list items, formatted lines, or wikis where
    // full-document Plate Markdown serialization differs slightly from stored Markdown.
    return mapViewerTextSelection(selectedText, source, {
        before: text.slice(0, start),
        after: text.slice(end),
    });
}

export async function wikiMarkdownRevision(source: string): Promise<string> {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(source));
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}
