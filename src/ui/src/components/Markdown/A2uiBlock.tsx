import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { A2uiSurface, MarkdownComponentContext, type MarkdownComponentProps, type ReactCatalogComponent } from "@a2ui/react";
import { MessageProcessor } from "@a2ui/web_core";
import { basicCatalog as basicCatalogV1 } from "@a2ui/web_core/catalogs/basic/v1";
import { basicCatalog as basicCatalogV09 } from "@a2ui/web_core/v0_9/basic_catalog";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import MarkdownCodeBlock from "@/components/Markdown/CodeBlock";
import { parseA2uiPayload } from "@/components/Markdown/a2ui-parser";
import Box from "@/components/base/Box";
import "./A2uiBlock.css";

const A2UI_REMARK_PLUGINS = [[remarkGfm, { singleTilde: false }]] as never;

const A2uiInlineMarkdown = ({ markdown }: MarkdownComponentProps) => (
    <div className="a2ui-md">
        <Markdown remarkPlugins={A2UI_REMARK_PLUGINS}>{markdown}</Markdown>
    </div>
);

type A2uiBlockProps = {
    code: string;
    onAction?: ConstructorParameters<typeof MessageProcessor>[1];
};

const A2uiBlock = ({ code, onAction }: A2uiBlockProps) => {
    const [t] = useTranslation();
    const [state, setState] = useState<{
        processor?: MessageProcessor<ReactCatalogComponent>;
        error: string;
        version: number;
    }>({ error: "", version: 0 });

    useEffect(() => {
        let processor: MessageProcessor<ReactCatalogComponent> | undefined;
        try {
            const messages = parseA2uiPayload(code);
            processor = new MessageProcessor<ReactCatalogComponent>([basicCatalogV1, basicCatalogV09], onAction);
            const created = processor.onSurfaceCreated(() => setState((prev) => ({ ...prev, version: prev.version + 1 })));
            const deleted = processor.onSurfaceDeleted(() => setState((prev) => ({ ...prev, version: prev.version + 1 })));
            processor.processMessages(messages as never);
            setState({ processor, error: "", version: 1 });
            return () => {
                created.unsubscribe();
                deleted.unsubscribe();
                processor?.dispose();
            };
        } catch (error) {
            processor?.dispose();
            setState({
                processor: undefined,
                error: error instanceof Error ? error.message : "Invalid A2UI payload",
                version: 0,
            });
            return undefined;
        }
    }, [code, onAction]);

    if (state.error) {
        return (
            <Box className="my-2 min-w-0" data-a2ui-fallback="true">
                <p className="text-error mb-1 text-xs">{t("common.A2UI render error", { error: state.error })}</p>
                <MarkdownCodeBlock language="a2ui" code={code} />
            </Box>
        );
    }

    if (!state.processor) {
        return <Box className="my-2 min-w-0" data-a2ui-loading="true" />;
    }

    const surfaces = Array.from(state.processor.model.surfacesMap.values());
    if (surfaces.length === 0) {
        return (
            <Box className="my-2 min-w-0" data-a2ui-fallback="true">
                <MarkdownCodeBlock language="a2ui" code="No A2UI surface was created" />
            </Box>
        );
    }

    return (
        <MarkdownComponentContext.Provider value={A2uiInlineMarkdown}>
            <Box
                className="my-3 flow-root w-full min-w-0 max-w-full overflow-x-auto rounded-xl border border-border/70 bg-muted/20 p-4 shadow-sm"
                data-a2ui-surface="true"
            >
                {surfaces.map((surface) => (
                    <A2uiSurface key={surface.id} surface={surface} />
                ))}
            </Box>
        </MarkdownComponentContext.Provider>
    );
};

export default A2uiBlock;
