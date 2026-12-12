import Box from "@/components/base/Box";
import Button from "@/components/base/Button";
import IconComponent from "@/components/base/IconComponent";
import Skeleton from "@/components/base/Skeleton";
import Tabs from "@/components/base/Tabs";
import Toast from "@/components/base/Toast";
import Tooltip from "@/components/base/Tooltip";
import useChangeWikiOrder from "@/controllers/api/wiki/useChangeWikiOrder";
import useDeleteWiki from "@/controllers/api/wiki/useDeleteWiki";
import { applyOptimisticOrder } from "@/core/helpers/dnd/applyOptimisticOrder";
import { renderClonedPreview } from "@/core/helpers/dnd/renderClonedPreview";
import { singleDndHelpers } from "@/core/helpers/dnd";
import { SINGLE_ROW_IDLE } from "@/core/helpers/dnd/createDndSingleRowEvents";
import { TSingleRowState } from "@/core/helpers/dnd/types";
import setupApiErrorHandler from "@/core/helpers/setupApiErrorHandler";
import { ProjectWiki } from "@/core/models";
import { useBoardWiki } from "@/core/providers/BoardWikiProvider";
import { cn } from "@/core/utils/ComponentUtils";
import { BOARD_WIKI_DND_SYMBOL_SET } from "@/pages/BoardPage/components/wiki/WikiConstants";
import { DropIndicator } from "@atlaskit/pragmatic-drag-and-drop-react-drop-indicator/box";
import { memo, useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import invariant from "tiny-invariant";

export interface IWikiTabProps {
    wiki: ProjectWiki.TModel;
}

export function SkeletonWikiTab() {
    return <Skeleton h="8" w={{ initial: "14", sm: "20", md: "28" }} />;
}

function WikiTab({ wiki }: IWikiTabProps) {
    const { modeType } = useBoardWiki();
    const [state, setState] = useState<TSingleRowState>(SINGLE_ROW_IDLE);
    const order = wiki.useField("order");
    const forbidden = wiki.useField("forbidden");
    const outerRef = useRef<HTMLDivElement | null>(null);
    const draggableRef = useRef<HTMLButtonElement | null>(null);

    useEffect(() => {
        if (forbidden || modeType !== "reorder") {
            return;
        }

        const outer = outerRef.current;
        const draggable = draggableRef.current;
        invariant(outer && draggable);

        return singleDndHelpers.row({
            row: wiki,
            symbolSet: BOARD_WIKI_DND_SYMBOL_SET,
            draggable: draggable,
            dropTarget: outer,
            isHorizontal: true,
            setState,
            renderPreview({ container }) {
                renderClonedPreview(outer, container);
            },
        });
    }, [wiki, order, forbidden, modeType]);

    return (
        <Box position="relative" ref={outerRef}>
            {state.type === "is-over" && <DropIndicator edge={state.closestEdge} gap="4px" />}
            <WikiTabDisplay wiki={wiki} draggableRef={draggableRef} />
        </Box>
    );
}

interface IWikiTabDisplayProps {
    wiki: ProjectWiki.TModel;
    draggableRef?: React.RefObject<HTMLButtonElement | null>;
}

const WikiTabDisplay = memo(({ wiki, draggableRef }: IWikiTabDisplayProps) => {
    const [t] = useTranslation();
    const { project, wikis, modeType, changeTab } = useBoardWiki();
    const forbidden = wiki.useField("forbidden");
    const title = wiki.useField("title");
    const order = wiki.useField("order");
    const { mutateAsync: deleteWikiMutateAsync } = useDeleteWiki({ interceptToast: true });
    const { mutate: changeWikiOrderMutate, isPending: isReordering } = useChangeWikiOrder();

    const sortedWikis = [...wikis].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    const currentIndex = sortedWikis.findIndex((item) => item.uid === wiki.uid);
    const canMoveLeft = currentIndex > 0;
    const canMoveRight = currentIndex >= 0 && currentIndex < sortedWikis.length - 1;

    const handleTriggerClick = useCallback(() => {
        if (forbidden || modeType === "reorder") {
            return;
        }

        changeTab(wiki.uid);
    }, [changeTab, forbidden, modeType, wiki.uid]);

    const moveWiki = useCallback(
        (direction: -1 | 1) => (e: React.MouseEvent) => {
            e.preventDefault();
            e.stopPropagation();

            if (forbidden || isReordering) {
                return;
            }

            const ordered = [...wikis].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
            const index = ordered.findIndex((item) => item.uid === wiki.uid);
            const targetIndex = index + direction;
            if (index < 0 || targetIndex < 0 || targetIndex >= ordered.length) {
                return;
            }

            const reordered = [...ordered];
            const [moved] = reordered.splice(index, 1);
            reordered.splice(targetIndex, 0, moved);

            const { undo } = applyOptimisticOrder(ordered, reordered);
            const rollback = () => {
                undo();
            };
            changeWikiOrderMutate(
                {
                    project_uid: project.uid,
                    wiki_uid: wiki.uid,
                    order: wiki.order,
                },
                {
                    onError: (error) => {
                        const { handle } = setupApiErrorHandler({
                            code: { after: rollback },
                            wildcard: { after: rollback },
                        });
                        handle(error);
                    },
                }
            );
        },
        [changeWikiOrderMutate, forbidden, isReordering, order, project.uid, wiki, wikis]
    );

    const deleteWiki = (e: React.MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();

        const promise = deleteWikiMutateAsync({
            project_uid: project.uid,
            wiki_uid: wiki.uid,
        });

        Toast.Add.promise(promise, {
            loading: t("common.Deleting..."),
            error: (error) => {
                const messageRef = { message: "" };
                const { handle } = setupApiErrorHandler({}, messageRef);

                handle(error);
                return messageRef.message;
            },
            success: () => {
                return t("successes.Wiki page deleted successfully.");
            },
            finally: () => {},
        });
    };

    return (
        <Tooltip.Root>
            <Tabs.Trigger
                value={wiki.uid}
                id={`board-wiki-${wiki.uid}-tab`}
                disabled={forbidden}
                className={cn(
                    "cursor-pointer rounded-lg px-3 py-1.5 text-xs font-medium ring-primary transition-colors",
                    "data-[state=active]:bg-background data-[state=active]:text-foreground data-[state=active]:shadow-sm",
                    modeType === "delete" && "pr-1",
                    modeType === "reorder" && !forbidden && "cursor-grab gap-1 px-2 active:cursor-grabbing"
                )}
                onClick={handleTriggerClick}
                ref={draggableRef}
            >
                {modeType === "reorder" && !forbidden && <IconComponent icon="grip-vertical" size="3" className="text-muted-foreground" />}
                <Tooltip.Trigger asChild>
                    <span className="max-w-40 truncate">{forbidden ? t("wiki.Private") : title}</span>
                </Tooltip.Trigger>
                {modeType === "reorder" && !forbidden && (
                    <span className="ml-1 inline-flex items-center gap-0.5">
                        <Button
                            asChild
                            variant="ghost"
                            size="icon-sm"
                            title={t("wiki.Move left", { defaultValue: "Move left" })}
                            className={cn("size-5", (!canMoveLeft || isReordering) && "pointer-events-none opacity-40")}
                            onClick={moveWiki(-1)}
                        >
                            <span aria-disabled={!canMoveLeft || isReordering}>
                                <IconComponent icon="chevron-left" size="3" />
                            </span>
                        </Button>
                        <Button
                            asChild
                            variant="ghost"
                            size="icon-sm"
                            title={t("wiki.Move right", { defaultValue: "Move right" })}
                            className={cn("size-5", (!canMoveRight || isReordering) && "pointer-events-none opacity-40")}
                            onClick={moveWiki(1)}
                        >
                            <span aria-disabled={!canMoveRight || isReordering}>
                                <IconComponent icon="chevron-right" size="3" />
                            </span>
                        </Button>
                    </span>
                )}
                {modeType === "delete" && (
                    <Button
                        asChild
                        variant="destructive-ghost"
                        size="icon-sm"
                        title={t("common.Delete")}
                        className="ml-2 size-6"
                        onClick={deleteWiki}
                    >
                        <span>
                            <IconComponent icon="trash-2" size="3" />
                        </span>
                    </Button>
                )}
            </Tabs.Trigger>
            <Tooltip.Content>{forbidden ? t("wiki.Private") : title}</Tooltip.Content>
        </Tooltip.Root>
    );
});

export default WikiTab;
