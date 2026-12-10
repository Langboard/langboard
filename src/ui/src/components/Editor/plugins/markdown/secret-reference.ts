import type { Link, Node } from "mdast";
import type { Plugin } from "unified";
import { visit } from "unist-util-visit";
import { secretReferenceHistoryHref } from "@/core/utils/SecretReferenceLink";
import { SECRET_REFERENCE_KEY, sanitizeSecretLabel, type TSecretReferenceElement } from "../secret-reference-base";

/**
 * Keep canonical secret links as standard MDAST `link` nodes during remark parsing so
 * `@platejs/markdown`'s `tableCell` deserializer always treats them as inline nodes
 * (never splitting or dropping them when mixed with text in a table cell).
 * Sanitize captions here so non-logical text can never enter the Slate AST.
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

/** Post-deserialize Slate tree pass: convert canonical secret `a` nodes into void `secretReference` elements. */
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
            return { ...el, children: normalizeSecretReferenceNodes(el.children) };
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
