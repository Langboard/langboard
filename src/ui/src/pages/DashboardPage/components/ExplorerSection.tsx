import { cn } from "@/core/utils/ComponentUtils";
import { useId, useLayoutEffect, useRef } from "react";
import { useDrag, useDragLayer, useDrop } from "react-dnd";
import { useTranslation } from "react-i18next";
import IconComponent from "@/components/base/IconComponent";
import { formatNumber } from "@/core/utils/LocaleFormat";

export const EXPLORER_SECTION_LIMIT = 10;

export interface IExplorerSectionProps {
    title: string;
    icon?: React.ComponentProps<typeof IconComponent>["icon"];
    className?: string;
    count: number;
    collapsed: boolean;
    expanded: boolean;
    onToggle: () => void;
    onExpand: () => void;
    headerProps?: React.ButtonHTMLAttributes<HTMLButtonElement>;
    children: React.ReactNode;
    actions?: React.ReactNode;
    reorder?: { id: string; index: number; preview: (from: string, to: string) => void; finish: (commit: boolean) => void };
}

export default function ExplorerSection({
    title,
    icon,
    className,
    count,
    collapsed,
    expanded,
    onToggle,
    onExpand,
    headerProps,
    children,
    actions,
    reorder,
}: IExplorerSectionProps) {
    const [t, i18n] = useTranslation();
    const contentID = useId();
    const sectionRef = useRef<HTMLElement | null>(null);
    const [{ isDragging }, drag, preview] = useDrag(
        () => ({
            type: "langboard-explorer-section",
            item: { id: reorder?.id, index: reorder?.index },
            canDrag: !!reorder && !!headerProps?.draggable,
            end: (_item, monitor) => reorder?.finish(monitor.didDrop()),
            collect: (monitor) => ({ isDragging: monitor.isDragging() }),
        }),
        [reorder, headerProps?.draggable]
    );
    const pointer = useDragLayer((monitor) => monitor.getClientOffset());
    const [{ isOver, item }, drop] = useDrop(
        () => ({
            accept: "langboard-explorer-section",
            canDrop: () => !!reorder && !!headerProps?.draggable,
            collect: (monitor) => ({
                isOver: monitor.isOver({ shallow: true }),
                item: monitor.getItem() as { id?: string; index?: number } | null,
            }),
            drop: () => ({}),
        }),
        [reorder, headerProps?.draggable]
    );
    useLayoutEffect(() => {
        if (!isOver || !reorder || !item?.id || typeof item.index !== "number" || item.id === reorder.id || !pointer) return;
        const bounds = sectionRef.current?.getBoundingClientRect();
        if (!bounds || pointer.y < bounds.top || pointer.y > bounds.bottom) return;
        const halfway = bounds.top + bounds.height / 2;
        if (item.index < reorder.index && pointer.y < halfway) return;
        if (item.index > reorder.index && pointer.y > halfway) return;
        item.index = reorder.index;
        reorder.preview(item.id, reorder.id);
    }, [isOver, item, pointer, reorder]);
    return (
        <section
            ref={(node) => {
                sectionRef.current = node;
                drop(node);
                preview(node);
            }}
            className={cn(
                "relative mb-3 shrink-0",
                className,
                isDragging && "rounded-md bg-muted/50 outline outline-dashed outline-1 outline-primary [&>*]:opacity-30"
            )}
            data-explorer-dragging={isDragging || undefined}
            aria-label={title}
        >
            <div className="group/section-header mb-0.5 flex items-center justify-between gap-1 px-0.5">
                <h2 className="min-w-0 flex-1">
                    <button
                        {...headerProps}
                        ref={(node) => {
                            drag(node);
                        }}
                        type="button"
                        aria-expanded={!collapsed}
                        aria-controls={contentID}
                        className={cn(
                            "inline-flex max-w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left",
                            "text-[13px] font-semibold tracking-tight text-foreground/85 hover:bg-muted/70 hover:text-foreground",
                            headerProps?.draggable && "cursor-grab active:cursor-grabbing"
                        )}
                        onClick={onToggle}
                    >
                        {icon && <IconComponent icon={icon} size="3.5" className="shrink-0 text-muted-foreground" aria-hidden="true" />}
                        <span className="truncate">{title}</span>
                        <span className="text-[11px] font-normal text-muted-foreground/80">{formatNumber(count, i18n.language)}</span>
                        <IconComponent
                            icon={collapsed ? "chevron-right" : "chevron-down"}
                            size="3.5"
                            className="shrink-0 text-muted-foreground opacity-0 transition-opacity duration-150 group-hover/section-header:opacity-100 group-focus-within/section-header:opacity-100"
                        />
                        {headerProps?.draggable && (
                            <IconComponent
                                icon="grip-vertical"
                                size="3.5"
                                className="shrink-0 text-muted-foreground/70 opacity-0 transition-opacity duration-150 group-hover/section-header:opacity-100 group-focus-within/section-header:opacity-100"
                            />
                        )}
                    </button>
                </h2>
                {actions && (
                    <div className="shrink-0 opacity-0 transition-opacity duration-150 group-hover/section-header:opacity-100 group-focus-within/section-header:opacity-100">
                        {actions}
                    </div>
                )}
            </div>
            <div id={contentID} hidden={collapsed} className="pl-3">
                {!collapsed && children}
                {!collapsed && count > EXPLORER_SECTION_LIMIT && (
                    <button
                        type="button"
                        aria-expanded={expanded}
                        className="rounded px-2 py-1 text-left text-xs text-muted-foreground hover:bg-muted"
                        onClick={onExpand}
                    >
                        {expanded ? t("dashboard.Show fewer items") : t("dashboard.Show more items", { count: count - EXPLORER_SECTION_LIMIT })}
                    </button>
                )}
            </div>
        </section>
    );
}
