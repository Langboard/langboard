import { secretReferenceHistoryHref } from "@/core/utils/SecretReferenceLink";
import { createSlatePlugin, ElementApi, type TElement } from "platejs";

export const SECRET_REFERENCE_KEY = "secretReference";
const SAFE_SECRET_LABEL = /^[a-z0-9_-]+(?:\/[a-z0-9_-]+){0,7}$/;
const SECRET_MARKDOWN_PATTERN = /^\[([^\]]*)\]\((secret:\/\/ref\/[A-Za-z0-9]{1,11})\)$/;
const SECRET_URI_PATTERN = /^(secret:\/\/ref\/[A-Za-z0-9]{1,11})$/;

export function sanitizeSecretLabel(raw: unknown): string | undefined {
    if (typeof raw !== "string") return undefined;
    const trimmed = raw.trim();
    if (!trimmed || trimmed === "••••" || !SAFE_SECRET_LABEL.test(trimmed)) return undefined;
    return trimmed;
}

export interface TSecretReferenceElement extends TElement {
    uri: string;
    label?: string;
}

export const BaseSecretReferencePlugin = createSlatePlugin({
    key: SECRET_REFERENCE_KEY,
    node: { isElement: true, isInline: true, isVoid: true },
}).overrideEditor(({ editor, tf: { normalizeNode, insertText, insertData } }) => ({
    transforms: {
        insertText(text, options) {
            const trimmed = text.trim();
            const mdMatch = trimmed.match(SECRET_MARKDOWN_PATTERN);
            if (mdMatch && secretReferenceHistoryHref(mdMatch[2])) {
                const label = sanitizeSecretLabel(mdMatch[1]);
                editor.tf.insertNodes({
                    type: SECRET_REFERENCE_KEY,
                    uri: mdMatch[2],
                    ...(label ? { label } : {}),
                    children: [{ text: "" }],
                });
                return;
            }
            const uriMatch = trimmed.match(SECRET_URI_PATTERN);
            if (uriMatch && secretReferenceHistoryHref(uriMatch[1])) {
                editor.tf.insertNodes({
                    type: SECRET_REFERENCE_KEY,
                    uri: uriMatch[1],
                    children: [{ text: "" }],
                });
                return;
            }
            insertText(text, options);
        },
        insertData(data) {
            const plain = data.getData("text/plain")?.trim();
            if (plain) {
                const mdMatch = plain.match(SECRET_MARKDOWN_PATTERN);
                if (mdMatch && secretReferenceHistoryHref(mdMatch[2])) {
                    const label = sanitizeSecretLabel(mdMatch[1]);
                    editor.tf.insertNodes({
                        type: SECRET_REFERENCE_KEY,
                        uri: mdMatch[2],
                        ...(label ? { label } : {}),
                        children: [{ text: "" }],
                    });
                    return;
                }
                const uriMatch = plain.match(SECRET_URI_PATTERN);
                if (uriMatch && secretReferenceHistoryHref(uriMatch[1])) {
                    editor.tf.insertNodes({
                        type: SECRET_REFERENCE_KEY,
                        uri: uriMatch[1],
                        children: [{ text: "" }],
                    });
                    return;
                }
            }
            insertData(data);
        },
        normalizeNode([node, path]) {
            if (node.type === "a" && secretReferenceHistoryHref(node.url)) {
                const rawText = Array.isArray(node.children)
                    ? node.children
                          .map((c: unknown) =>
                              c && typeof c === "object" && "text" in c && typeof (c as { text?: unknown }).text === "string"
                                  ? (c as { text: string }).text
                                  : ""
                          )
                          .join("")
                    : "";
                const label = sanitizeSecretLabel(rawText);
                editor.tf.replaceNodes(
                    { type: SECRET_REFERENCE_KEY, uri: node.url, ...(label ? { label } : {}), children: [{ text: "" }] },
                    { at: path }
                );
                return;
            }
            if (
                node.type === SECRET_REFERENCE_KEY &&
                ElementApi.isElement(node) &&
                (node.children.length !== 1 || node.children[0].text !== "" || Object.keys(node.children[0]).length !== 1)
            ) {
                editor.tf.replaceNodes([{ text: "" }], { at: path, children: true, voids: true, removeNodes: { voids: true } });
                return;
            }
            normalizeNode([node, path]);
        },
    },
}));
