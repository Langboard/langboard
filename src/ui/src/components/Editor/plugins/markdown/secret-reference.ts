import type { Link, Node, Parent, RootContent } from "mdast";
import type { Plugin } from "unified";
import { visit } from "unist-util-visit";
import { secretReferenceHistoryHref } from "@/core/utils/SecretReferenceLink";
import { SECRET_REFERENCE_KEY, sanitizeSecretLabel, type TSecretReferenceElement } from "../secret-reference-base";

interface SecretReferenceNode extends Node {
    type: typeof SECRET_REFERENCE_KEY;
    uri: string;
    label?: string;
}

declare module "mdast" {
    interface RootContentMap {
        secretReference: SecretReferenceNode;
    }
}

/** A canonical reference becomes metadata-only; only valid public logical names are preserved as labels. */
export const remark: Plugin = function () {
    return (tree: Node) => {
        visit(tree, "link", (node: Link, index: number | undefined, parent: Parent | undefined) => {
            if (!parent || index === undefined || !secretReferenceHistoryHref(node.url)) return;
            const rawText = (node.children ?? [])
                .map((child) => ("value" in child && typeof child.value === "string" ? child.value : ""))
                .join("");
            const label = sanitizeSecretLabel(rawText);
            const replacement: SecretReferenceNode = {
                type: SECRET_REFERENCE_KEY,
                uri: node.url,
                ...(label ? { label } : {}),
            };
            parent.children.splice(index, 1, replacement as RootContent);
        });
    };
};

export const rules = {
    secretReference: {
        deserialize: (node: SecretReferenceNode): TSecretReferenceElement => ({
            type: SECRET_REFERENCE_KEY,
            uri: node.uri,
            ...(node.label ? { label: node.label } : {}),
            children: [{ text: "" }],
        }),
        serialize: (node: TSecretReferenceElement): Link => ({
            type: "link",
            url: secretReferenceHistoryHref(node.uri) ? node.uri : "",
            children: [{ type: "text", value: sanitizeSecretLabel(node.label) ?? "••••" }],
        }),
    },
};
