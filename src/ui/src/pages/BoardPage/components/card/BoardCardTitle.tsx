import { flipDraftKey, useCardFlipDraftStore } from "./CardFlipDraftStore";
import Dialog from "@/components/base/Dialog";
import Flex from "@/components/base/Flex";
import IconComponent from "@/components/base/IconComponent";
import Skeleton from "@/components/base/Skeleton";
import Button from "@/components/base/Button";
import Collaborative from "@/components/Collaborative";
import useBoardTitle from "../useBoardTitle";
import { useBoardCard } from "@/core/providers/BoardCardProvider";
import { usePageHeader } from "@/core/providers/PageHeaderProvider";
import { cn } from "@/core/utils/ComponentUtils";
import { useBoardCardSectionSaveActions } from "@/pages/BoardPage/components/card/BoardCardSectionSaveProvider";
import { EEditorCollaborationType } from "@langboard/core/constants";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

export function SkeletonBoardCardTitle() {
    return (
        <Dialog.Title>
            <Skeleton h="8" className="w-1/3" />
        </Dialog.Title>
    );
}

function BoardCardTitle({ className, useDialogTitle = true }: { className?: string; useDialogTitle?: bool }): React.JSX.Element {
    const { setPageAliasRef } = usePageHeader();
    const { card, currentUser, projectUID, isCardEditing, canEditCard } = useBoardCard();
    const [t] = useTranslation();
    const { registerSectionCancelHandler, registerSectionSaveHandler } = useBoardCardSectionSaveActions();
    const restoredDraft = useCardFlipDraftStore.getState().drafts[flipDraftKey(currentUser.uid, projectUID, card.uid)];
    const title = card.useField("title");
    const updateCollaborativeTitleRef = useRef<((value: string) => void) | null>(null);
    const resetCollaborativeTitleRef = useRef<((value: string) => void) | null>(null);
    const [draftTitle, setDraftTitle] = useState(restoredDraft?.title ?? title);
    const canStartEditing = canEditCard && isCardEditing;

    const {
        titleSpanRef,
        textareaRef,
        height,
        isOpened,
        isTitleWrapping,
        titleMaxHeight,
        showCollapse,
        isEditing,
        setIsEditing,
        syncHeight,
        handleStartEditing,
        handleToggleOpened,
        handleTitleKeyDown,
    } = useBoardTitle(title, canStartEditing);

    const handleTitleValueChange = useCallback(
        (nextTitle: string) => {
            setDraftTitle(nextTitle);
            requestAnimationFrame(syncHeight);
        },
        [syncHeight]
    );

    const handleCollaborativeValueReady = useCallback((updateValue: ((value: string) => void) | null) => {
        updateCollaborativeTitleRef.current = updateValue;
    }, []);

    const handleCollaborativeValueResetReady = useCallback((resetValue: ((value: string) => void) | null) => {
        resetCollaborativeTitleRef.current = resetValue;
    }, []);

    const saveTitle = useCallback(() => {
        const nextTitle = draftTitle.trim();
        const originalTitle = title.trim();
        if (!nextTitle || nextTitle === originalTitle) {
            resetCollaborativeTitleRef.current?.(title);
            setDraftTitle(title);
            return null;
        }

        return { title: nextTitle };
    }, [draftTitle, title]);

    const cancelTitle = useCallback(() => {
        resetCollaborativeTitleRef.current?.(title);
        setDraftTitle(title);
        setIsEditing(false);
    }, [title]);

    useEffect(() => {
        setPageAliasRef.current(title);
    }, [title]);

    useEffect(() => {
        if (!isCardEditing) {
            setIsEditing(false);
            setDraftTitle(title);
        }
    }, [isCardEditing, title]);

    const readDraftTitle = useCallback(() => draftTitle.trim() || title.trim(), [draftTitle, title]);
    useEffect(() => registerSectionSaveHandler("title", saveTitle, readDraftTitle), [registerSectionSaveHandler, saveTitle, readDraftTitle]);
    useEffect(() => registerSectionCancelHandler("title", cancelTitle), [cancelTitle, registerSectionCancelHandler]);

    const Title = useDialogTitle ? Dialog.Title : "div";

    return (
        <Title className={cn("mr-20 min-w-0 flex-1 text-2xl xs:mr-[88px]", className)}>
            {!isEditing ? (
                <Flex className="min-w-0">
                    <span
                        className={cn(
                            "block min-w-0 flex-1 overflow-hidden transition-[max-height] duration-200 ease-in-out",
                            isTitleWrapping ? "whitespace-normal break-all" : "truncate",
                            canStartEditing && "cursor-text rounded-sm hover:bg-accent/40"
                        )}
                        style={{ maxHeight: titleMaxHeight }}
                        ref={titleSpanRef}
                        onPointerDown={handleStartEditing}
                    >
                        {title}
                    </span>
                    <Flex items="start" gap="1" ml="1" className="shrink-0">
                        <Button
                            variant="ghost"
                            size="icon-sm"
                            onClick={handleToggleOpened}
                            title={t(`card.${isOpened ? "Hide" : "Show"} title`)}
                            className={showCollapse ? "" : "hidden"}
                        >
                            <IconComponent
                                icon="chevron-down"
                                size="5"
                                className={cn("transition-transform duration-150 motion-reduce:transition-none", isOpened ? "rotate-180" : "")}
                            />
                        </Button>
                    </Flex>
                </Flex>
            ) : (
                <Collaborative.Textarea
                    ref={textareaRef}
                    collaborationType={EEditorCollaborationType.Card}
                    uid={card.uid}
                    section="title"
                    field="title"
                    defaultValue={restoredDraft?.title ?? title}
                    resetSyncedValueToDefault
                    className={cn(
                        "min-h-8 break-all rounded-none border-x-0 border-t-0 p-0 text-2xl scrollbar-hide",
                        "focus-visible:border-b-primary focus-visible:ring-0"
                    )}
                    resize="none"
                    style={{ height }}
                    onCollaborativeValueReady={handleCollaborativeValueReady}
                    onCollaborativeValueResetReady={handleCollaborativeValueResetReady}
                    onValueChange={handleTitleValueChange}
                    onKeyDown={handleTitleKeyDown}
                />
            )}
        </Title>
    );
}

export default BoardCardTitle;
