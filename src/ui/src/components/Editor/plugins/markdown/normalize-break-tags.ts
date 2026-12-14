import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkGfm from "remark-gfm";
import { visit } from "unist-util-visit";

const parser = unified().use(remarkParse).use(remarkGfm, { singleTilde: false });

/** MDX requires self-closing tags. Use Markdown positions to leave code and escaped text intact. */
export function normalizeBreakTags(source: string): string {
    // Convert numeric LF entities (&#xA; / &#10;) outside fenced code blocks into <br />
    // so GFM table cells containing multiple lines + secret://ref/... links do not drop inline nodes.
    let normalized = source;
    if (/&#(?:x0*a|0*10);/i.test(normalized)) {
        const parts = normalized.split(/(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$))/g);
        normalized = parts
            .map((part, idx) => (idx % 2 === 1 ? part : part.replace(/&#(?:x0*a|0*10);/gi, "<br />")))
            .join("");
    }
    if (!/<br\s*\/?\s*>/i.test(normalized)) return normalized;
    const edits: { start: number; end: number }[] = [];
    visit(parser.parse(normalized), "html", (node) => {
        const start = node.position?.start.offset;
        const end = node.position?.end.offset;
        if (start !== undefined && end !== undefined && /^<br\s*\/?\s*>$/i.test(node.value)) {
            edits.push({ start, end });
        }
    });
    for (const { start, end } of edits.reverse()) {
        normalized = normalized.slice(0, start) + "<br />" + normalized.slice(end);
    }
    return normalized;
}
