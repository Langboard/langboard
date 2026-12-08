import { MarkdownPlugin } from "@platejs/markdown";
import { createSlateEditor } from "platejs";
import { memo, useMemo } from "react";
import { BaseEditorKit } from "@/components/Editor/editor-base-kit";
import { BaseInternalLinkKit } from "@/components/Editor/plugins/internal-link-base-kit";
import { EditorStatic } from "@/components/plate-ui/editor-static";
import A2uiBlock from "@/components/Markdown/A2uiBlock";
import { extractA2uiFenceSource } from "@/components/Markdown/a2ui-parser";

const StaticMarkdownKit = [...BaseEditorKit, ...BaseInternalLinkKit];

export const StaticMarkdownContent = memo(({ content }: { content: string }): React.JSX.Element => {
    const a2uiSource = extractA2uiFenceSource(content);
    const editor = useMemo(() => createSlateEditor({ plugins: StaticMarkdownKit }), []);
    const value = useMemo(
        () => (a2uiSource !== null ? [] : editor.getApi(MarkdownPlugin).markdown.deserialize(content)),
        [a2uiSource, content, editor],
    );

    if (a2uiSource !== null) {
        return <A2uiBlock code={a2uiSource} />;
    }

    return <EditorStatic editor={editor} value={value} variant="ai" className="h-full min-h-0 px-0" />;
});
