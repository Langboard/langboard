/* eslint-disable @typescript-eslint/no-explicit-any */
import { MarkdownPlugin, remarkMdx, type SerializeMdOptions } from "@platejs/markdown";
import { KEYS, bindFirst } from "platejs";
import { remarkGfmWithDoubleTilde } from "./markdown/gfm";
import remarkMath from "remark-math";
import { EscapeMarkdown, InternalLinkMarkdown, MentionMarkdown, CodeDrawingMarkdown } from "@/components/Editor/plugins/markdown";
import * as SecretReferenceMarkdown from "./markdown/secret-reference";
import { serializeListNumbers } from "./markdown/list-number";

import { preservedSource } from "./markdown-source/markdown-source-plugin";

import { blockquoteRule, QuoteStructurePlugin } from "./markdown/blockquote";

export const MarkdownKit = [
    QuoteStructurePlugin,
    MarkdownPlugin.configure({
        options: {
            disallowedNodes: [KEYS.suggestion],
            remarkPlugins: [
                remarkMath,
                CodeDrawingMarkdown.remark,
                remarkGfmWithDoubleTilde,
                remarkMdx,
                InternalLinkMarkdown.remark,
                SecretReferenceMarkdown.remark,
                MentionMarkdown.remark,
            ],
            rules: {
                blockquote: blockquoteRule,
                ...InternalLinkMarkdown.rules,
                ...SecretReferenceMarkdown.rules,
                ...(MentionMarkdown.rules as any),
                ...CodeDrawingMarkdown.rules,
            },
        },
    }).extendApi(({ editor }) => ({
        deserialize: bindFirst(EscapeMarkdown.deserialize(false), editor),
        deserializeInlineMd: bindFirst(EscapeMarkdown.deserialize(true), editor),
        serialize: (options?: SerializeMdOptions) => preservedSource(editor, options) ?? serializeListNumbers(editor, options),
    })),
];
