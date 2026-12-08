import { useEffect, useState } from "react";
import { A2uiSurface } from "@a2ui/react";
import { MessageProcessor } from "@a2ui/web_core";
import { basicCatalog } from "@a2ui/web_core/catalogs/basic/v1";
import MarkdownCodeBlock from "@/components/Markdown/CodeBlock";
import { parseA2uiPayload } from "@/components/Markdown/a2ui-parser";
import Box from "@/components/base/Box";

type A2uiBlockProps = {
    code: string;
    onAction?: ConstructorParameters<typeof MessageProcessor>[1];
};

const A2uiBlock = ({ code, onAction }: A2uiBlockProps) => {
    const [state, setState] = useState<{
        processor?: MessageProcessor;
        error: string;
        version: number;
    }>({ error: "", version: 0 });

    useEffect(() => {
        let processor: MessageProcessor | undefined;
        try {
            const messages = parseA2uiPayload(code);
            processor = new MessageProcessor([basicCatalog], onAction, {
                reportErrorsOnly: true,
            });
            const created = processor.onSurfaceCreated(() =>
                setState((prev) => ({ ...prev, version: prev.version + 1 })),
            );
            const deleted = processor.onSurfaceDeleted(() =>
                setState((prev) => ({ ...prev, version: prev.version + 1 })),
            );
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
                <p className="mb-1 text-xs text-error">A2UI를 표시할 수 없습니다. 원문을 확인하세요.</p>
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
        <Box
            className="my-2 flow-root w-full min-w-0 max-w-full overflow-x-auto rounded-lg border border-border/70 bg-background/80 p-3"
            data-a2ui-surface="true"
        >
            {surfaces.map((surface) => (
                <A2uiSurface key={surface.id} surface={surface} />
            ))}
        </Box>
    );
};

export default A2uiBlock;
