import { useEffect, useMemo } from "react";
import { useState } from "react";
import { A2uiSurface } from "@a2ui/react";
import { MessageProcessor } from "@a2ui/web_core";
import { basicCatalog } from "@a2ui/web_core/catalogs/basic/v1";
import MarkdownCodeBlock from "@/components/Markdown/CodeBlock";
import Box from "@/components/base/Box";

const MAX_A2UI_BYTES = 64 * 1024;

type A2uiBlockProps = {
    code: string;
};

const parseMessages = (code: string): unknown => {
    if (new TextEncoder().encode(code).byteLength > MAX_A2UI_BYTES) {
        throw new Error("A2UI section exceeds the 64 KiB limit");
    }

    const value: unknown = JSON.parse(code);
    return value;
};

const A2uiSurfaces = ({ processor }: { processor: MessageProcessor }) => {
    const [, setVersion] = useState(0);
    useEffect(() => {
        const created = processor.onSurfaceCreated(() => setVersion((version) => version + 1));
        const deleted = processor.onSurfaceDeleted(() => setVersion((version) => version + 1));
        return () => {
            created.unsubscribe();
            deleted.unsubscribe();
            processor.dispose();
        };
    }, [processor]);

    const surfaces = Array.from(processor.model.surfacesMap.values());
    if (surfaces.length === 0) {
        return <MarkdownCodeBlock language="a2ui" code="No A2UI surface was created" />;
    }

    return (
        <Box className="my-2 min-w-0 rounded-box border border-base-300 bg-base-100 p-3">
            {surfaces.map((surface) => (
                <A2uiSurface key={surface.id} surface={surface} />
            ))}
        </Box>
    );
};

const A2uiBlock = ({ code }: A2uiBlockProps) => {
    const result = useMemo(() => {
        try {
            const messages = parseMessages(code);
            const processor = new MessageProcessor([basicCatalog], undefined, {
                reportErrorsOnly: true,
            });
            processor.processMessages(messages as never);
            return {
                processor,
                error: "",
            };
        } catch (error) {
            return {
                processor: undefined,
                error: error instanceof Error ? error.message : "Invalid A2UI payload",
            };
        }
    }, [code]);

    if (result.error || !result.processor) {
        return (
            <Box className="my-2 min-w-0">
                <p className="mb-1 text-xs text-error">A2UI를 표시할 수 없습니다. 원문을 확인하세요.</p>
                <MarkdownCodeBlock language="a2ui" code={code} />
            </Box>
        );
    }

    return <A2uiSurfaces processor={result.processor} />;
};

export default A2uiBlock;
