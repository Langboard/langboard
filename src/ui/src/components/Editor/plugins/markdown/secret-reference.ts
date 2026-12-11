import type { Link, Node } from "mdast";
import type { Plugin } from "unified";
import { visit } from "unist-util-visit";
import { secretReferenceHistoryHref } from "@/core/utils/SecretReferenceLink";
import { SECRET_REFERENCE_KEY, sanitizeSecretLabel, type TSecretReferenceElement } from "../secret-reference-base";

const INLINE_ELEMENT_TYPES = new Set(["a", SECRET_REFERENCE_KEY, "mention", "internal_link", "inline_equation"]);

/**
 * Keep canonical secret links as standard MDAST `link` nodes during remark parsing and
 * sanitize captions so non-logical text can never enter the Slate AST.
 */
export const remark: Plugin = function () {
    return (tree: Node) => {
        visit(tree, "link", (node: Link) => {
            if (!secretReferenceHistoryHref(node.url)) return;
            const rawText = (node.children ?? [])
                .map((child) => ("value" in child && typeof child.value === "string" ? child.value : ""))
                .join("");
            const label = sanitizeSecretLabel(rawText);
            node.children = [{ type: "text", value: label ?? "••••" }];
        });
    };
};

function isInlineSlateNode(node: unknown): boolean {
    if (!node || typeof node !== "object") return false;
    const el = node as Record<string, unknown>;
    return !el.type || (typeof el.type === "string" && INLINE_ELEMENT_TYPES.has(el.type));
}

/**
 * Work around `@platejs/markdown`'s `table` deserializer which places inline elements
 * (`a`, `secretReference`, etc.) directly under `td`/`th` alongside `<p>` siblings,
 * causing Slate's normalizer to strip the inline elements.
 * When a `td`/`th` contains any inline element directly, merge contiguous `<p>` + inline
 * children into a single valid `<p>` (preserving explicit `<br>` breaks).
 */
function repairTableCellChildren(children: unknown[]): unknown[] {
    if (!children.some((child) => child && typeof child === "object" && isInlineSlateNode(child))) {
        return children;
    }
    const merged: unknown[] = [];
    let currentInlines: unknown[] = [];

    const flush = () => {
        if (currentInlines.length > 0) {
            merged.push({ type: "p", children: currentInlines });
            currentInlines = [];
        }
    };

    for (const child of children) {
        if (isInlineSlateNode(child)) {
            currentInlines.push(child);
        } else if (
            child &&
            typeof child === "object" &&
            (child as Record<string, unknown>).type === "p" &&
            Array.isArray((child as Record<string, unknown>).children)
        ) {
            if (currentInlines.length > 0) {
                currentInlines.push({ text: "\n" });
            }
            currentInlines.push(...((child as Record<string, unknown>).children as unknown[]));
        } else {
            flush();
            merged.push(child);
        }
    }
    flush();
    return merged.length > 0 ? merged : [{ type: "p", children: [{ text: "" }] }];
}

/** Post-deserialize Slate tree pass: convert canonical secret `a` nodes into void `secretReference` elements and repair table cells. */
export function normalizeSecretReferenceNodes<T>(nodes: T): T {
    if (!Array.isArray(nodes)) return nodes;
    return nodes.map((node) => {
        if (!node || typeof node !== "object") return node;
        const el = node as Record<string, unknown>;
        if (el.type === "a" && secretReferenceHistoryHref(el.url)) {
            const rawText = Array.isArray(el.children)
                ? el.children
                      .map((c: unknown) =>
                          c && typeof c === "object" && "text" in c && typeof (c as { text?: unknown }).text === "string"
                              ? (c as { text: string }).text
                              : ""
                      )
                      .join("")
                : "";
            const label = sanitizeSecretLabel(rawText);
            return {
                type: SECRET_REFERENCE_KEY,
                uri: el.url as string,
                ...(label ? { label } : {}),
                children: [{ text: "" }],
            };
        }
        if (Array.isArray(el.children)) {
            const normalizedChildren = normalizeSecretReferenceNodes(el.children);
            const finalChildren =
                el.type === "td" || el.type === "th" ? repairTableCellChildren(normalizedChildren) : normalizedChildren;
            return { ...el, children: finalChildren };
        }
        return node;
    }) as T;
}

export const rules = {
    secretReference: {
        deserialize: (node: { uri: string; label?: string }): TSecretReferenceElement => ({
            type: SECRET_REFERENCE_KEY,
            uri: node.uri,
            ...(sanitizeSecretLabel(node.label) ? { label: sanitizeSecretLabel(node.label) } : {}),
            children: [{ text: "" }],
        }),
        serialize: (node: TSecretReferenceElement): Link => ({
            type: "link",
            url: secretReferenceHistoryHref(node.uri) ? node.uri : "",
            children: [{ type: "text", value: sanitizeSecretLabel(node.label) ?? "••••" }],
        }),
    },
};
