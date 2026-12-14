import { MarkdownPlugin } from "@platejs/markdown";
import { createSlateEditor } from "platejs";
import { memo, useMemo } from "react";
import { BaseEditorKit } from "@/components/Editor/editor-base-kit";
import { BaseInternalLinkKit } from "@/components/Editor/plugins/internal-link-base-kit";
import { EditorStatic } from "@/components/plate-ui/editor-static";
import A2uiBlock from "@/components/Markdown/A2uiBlock";
import { splitMarkdownAndA2uiSegments } from "@/components/Markdown/a2ui-parser";

const StaticMarkdownKit = [...BaseEditorKit, ...BaseInternalLinkKit];

const StaticMarkdownSegment = memo(({ content }: { content: string }): React.JSX.Element => {
    const editor = useMemo(() => createSlateEditor({ plugins: StaticMarkdownKit }), []);
    const value = useMemo(() => editor.getApi(MarkdownPlugin).markdown.deserialize(content), [content, editor]);

    return <EditorStatic editor={editor} value={value} variant="ai" className="h-auto min-h-0 px-0" />;
});

export const StaticMarkdownContent = memo(({ content }: { content: string }): React.JSX.Element => {
    const segments = useMemo(() => splitMarkdownAndA2uiSegments(content), [content]);

    if (segments.length === 1) {
        const only = segments[0];
        return only.type === "a2ui" ? <A2uiBlock code={only.content} /> : <StaticMarkdownSegment content={only.content} />;
    }

    return (
        <div className="w-full min-w-0 space-y-2">
            {segments.map((segment, index) =>
                segment.type === "a2ui" ? (
                    <A2uiBlock key={`a2ui-${index}`} code={segment.content} />
                ) : (
                    <StaticMarkdownSegment key={`md-${index}`} content={segment.content} />
                ),
            )}
        </div>
    );
});
