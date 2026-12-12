import { getImageAlt } from "./media-image-alt";
import type { TCaptionProps, TImageElement, TResizableProps } from "platejs";
import type { SlateElementProps } from "platejs/static";
import { NodeApi } from "platejs";
import { SlateElement } from "platejs/static";
import { cn } from "@/core/utils/ComponentUtils";
import ImageThumbnail from "@/components/ImagePreviewDialog/ImageThumbnail";

export function ImageElementStatic(props: SlateElementProps<TImageElement & TCaptionProps & TResizableProps>) {
    const { align = "center", caption, url, width } = props.element;
    const hasExplicitWidth = width !== undefined;
    const captionText = caption?.[0] ? NodeApi.string(caption[0]).trim() : "";

    return (
        <SlateElement {...props} className="py-1.5">
            <figure className="group relative m-0 block w-fit max-w-full" style={{ width }}>
                <div className="relative min-w-[92px] max-w-full" style={{ textAlign: align }}>
                    <ImageThumbnail
                        className={cn(
                            "block h-auto max-w-full cursor-default object-cover px-0",
                            hasExplicitWidth ? "w-full" : "w-auto max-w-[min(100%,42rem)]",
                            "rounded-sm"
                        )}
                        alt={getImageAlt(props.element)}
                        src={url}
                    />
                    {captionText && <figcaption className="mx-auto mt-2 min-h-[24px] max-w-full">{captionText}</figcaption>}
                </div>
            </figure>
            {props.children}
        </SlateElement>
    );
}
