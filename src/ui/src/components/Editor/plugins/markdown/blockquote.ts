import { convertNodesDeserialize, convertNodesSerialize, type MdNodeParser, type MdBlockquote } from "@platejs/markdown";
import { createSlatePlugin, ElementApi, KEYS, TextApi } from "platejs";

export const QuoteStructurePlugin = createSlatePlugin({ key: "quoteStructure" }).overrideEditor(({ editor, tf: { normalizeNode } }) => ({
    transforms: {
        normalizeNode([node, path]) {
            if (ElementApi.isElement(node) && node.type === KEYS.blockquote) {
                const index = node.children.findIndex((child) => TextApi.isText(child) || editor.api.isInline(child));
                if (index >= 0) {
                    const children = [...node.children];
                    let end = index + 1;
                    while (end < children.length && (TextApi.isText(children[end]) || editor.api.isInline(children[end]))) end++;
                    children.splice(index, end - index, { type: KEYS.p, children: children.slice(index, end) });
                    editor.tf.replaceNodes({ ...node, children }, { at: path });
                    return;
                }
            }
            normalizeNode([node, path]);
        },
    },
}));

export const blockquoteRule: MdNodeParser<"blockquote"> = {
    deserialize: (node, decoration, options) => ({
        type: KEYS.blockquote,
        children: convertNodesDeserialize(node.children, decoration, options),
    }),
    serialize: (node, options) => ({
        type: "blockquote",
        children: convertNodesSerialize(node.children, options, true) as MdBlockquote["children"],
    }),
};
