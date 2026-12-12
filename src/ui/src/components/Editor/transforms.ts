"use client";

import type { PlateEditor } from "platejs/react";
import { insertCallout } from "@platejs/callout";
import { insertCodeBlock, toggleCodeBlock } from "@platejs/code-block";
import { insertDate } from "@platejs/date";
import { triggerFloatingLink } from "@platejs/link/react";
import { insertEquation, insertInlineEquation } from "@platejs/math";
import { insertAudioPlaceholder, insertFilePlaceholder, insertImagePlaceholder, insertMedia, insertVideoPlaceholder } from "@platejs/media";
import { TablePlugin } from "@platejs/table/react";
import { insertToc } from "@platejs/toc";
import { type NodeEntry, type Path, type TElement, ElementApi, KEYS, PathApi, TextApi } from "platejs";

const HEADING_TYPES = new Set<string>([KEYS.h1, KEYS.h2, KEYS.h3, KEYS.h4, KEYS.h5, KEYS.h6]);

const insertList = (editor: PlateEditor, type: string) => {
    editor.tf.insertNodes(
        editor.api.create.block({
            indent: 1,
            listStyleType: type,
        }),
        { select: true }
    );
};

const insertBlockMap: Record<string, (editor: PlateEditor, type: string) => void> = {
    [KEYS.listTodo]: insertList,
    [KEYS.ol]: insertList,
    [KEYS.ul]: insertList,
    [KEYS.audio]: (editor) => insertAudioPlaceholder(editor, { select: true }),
    [KEYS.callout]: (editor) => insertCallout(editor, { select: true }),
    [KEYS.codeBlock]: (editor) => insertCodeBlock(editor, { select: true }),
    [KEYS.equation]: (editor) => insertEquation(editor, { select: true }),
    [KEYS.file]: (editor) => insertFilePlaceholder(editor, { select: true }),
    [KEYS.img]: (editor) => insertImagePlaceholder(editor, { select: true }),
    [KEYS.mediaEmbed]: (editor) =>
        insertMedia(editor, {
            select: true,
            type: KEYS.mediaEmbed,
        }),
    [KEYS.table]: (editor) => editor.getTransforms(TablePlugin).insert.table({}, { select: true }),
    [KEYS.toc]: (editor) => insertToc(editor, { select: true }),
    [KEYS.video]: (editor) => insertVideoPlaceholder(editor, { select: true }),
};

const insertInlineMap: Record<string, (editor: PlateEditor, type: string) => void> = {
    [KEYS.date]: (editor) => insertDate(editor, { select: true }),
    [KEYS.inlineEquation]: (editor) => insertInlineEquation(editor, "", { select: true }),
    [KEYS.link]: (editor) => triggerFloatingLink(editor, { focused: true }),
};

type InsertBlockOptions = {
    upsert?: bool;
};

export const insertBlock = (editor: PlateEditor, type: string, options: InsertBlockOptions = {}) => {
    const { upsert = false } = options;

    editor.tf.withoutNormalizing(() => {
        const block = editor.api.block();

        if (!block) return;

        const [currentNode, path] = block;
        const isCurrentBlockEmpty = editor.api.isEmpty(currentNode);
        const currentBlockType = getBlockType(currentNode);

        const isSameBlockType = type === currentBlockType;

        if (upsert && isCurrentBlockEmpty && isSameBlockType) {
            return;
        }

        if (type in insertBlockMap) {
            insertBlockMap[type](editor, type);
        } else {
            editor.tf.insertNodes(editor.api.create.block({ type }), {
                at: PathApi.next(path),
                select: true,
            });
        }

        if (!isSameBlockType) {
            editor.tf.removeNodes({ previousEmptyBlock: true });
        }
    });
};

export const insertInlineElement = (editor: PlateEditor, type: string) => {
    if (insertInlineMap[type]) {
        insertInlineMap[type](editor, type);
    }
};

const setList = (editor: PlateEditor, type: string, entry: NodeEntry<TElement>) => {
    editor.tf.setNodes(
        editor.api.create.block({
            indent: 1,
            listStyleType: type,
        }),
        {
            at: entry[1],
        }
    );
};

const setBlockMap: Record<string, (editor: PlateEditor, type: string, entry: NodeEntry<TElement>) => void> = {
    [KEYS.listTodo]: setList,
    [KEYS.ol]: setList,
    [KEYS.ul]: setList,
    [KEYS.codeBlock]: (editor) => toggleCodeBlock(editor),
};

export const setBlockType = (editor: PlateEditor, type: string, { at }: { at?: Path } = {}) => {
    editor.tf.withoutNormalizing(() => {
        const setEntry = (entry: NodeEntry<TElement>) => {
            const [node, path] = entry;

            if (node[KEYS.listType]) {
                editor.tf.unsetNodes([KEYS.listType, "indent"], { at: path });
            }
            if (HEADING_TYPES.has(type)) {
                const isInTableCell = Boolean(
                    editor.api.above({
                        at: path,
                        match: (n) => ElementApi.isElement(n) && (n.type === KEYS.td || n.type === KEYS.th),
                    })
                );
                if (isInTableCell) {
                    if (node.type !== KEYS.p) {
                        editor.tf.setNodes({ type: KEYS.p }, { at: path });
                    }
                    editor.tf.setNodes({ bold: true }, { at: path, match: (n) => TextApi.isText(n) });
                    return;
                }
            }
            if (type in setBlockMap) {
                return setBlockMap[type](editor, type, entry);
            }
            if (node.type !== type) {
                editor.tf.setNodes({ type }, { at: path });
            }
        };

        if (at) {
            const entry = editor.api.node<TElement>(at);

            if (entry) {
                setEntry(entry);

                return;
            }
        }

        const entries = editor.api.blocks({ mode: "lowest" });

        entries.forEach((entry) => setEntry(entry));
    });
};

export const getBlockType = (block: TElement) => {
    if (block[KEYS.listType]) {
        if (block[KEYS.listType] === KEYS.ol) {
            return KEYS.ol;
        } else if (block[KEYS.listType] === KEYS.listTodo) {
            return KEYS.listTodo;
        } else {
            return KEYS.ul;
        }
    }

    return block.type;
};
