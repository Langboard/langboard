import Box from "@/components/base/Box";
import Button from "@/components/base/Button";
import Collaborative from "@/components/Collaborative";
import Flex from "@/components/base/Flex";
import IconComponent from "@/components/base/IconComponent";
import Toast from "@/components/base/Toast";
import useChangeWikiDetails from "@/controllers/api/wiki/useChangeWikiDetails";
import useBoardTitle from "../useBoardTitle";
import setupApiErrorHandler from "@/core/helpers/setupApiErrorHandler";
import { usePageNavigateRef } from "@/core/hooks/usePageNavigate";
import { ProjectWiki } from "@/core/models";
import { useBoardWiki } from "@/core/providers/BoardWikiProvider";
import { ROUTES } from "@/core/routing/constants";
import { cn } from "@/core/utils/ComponentUtils";
import { EEditorCollaborationType } from "@langboard/core/constants";
import { EHttpStatus } from "@langboard/core/enums";
import { memo, useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { useBoardWikiUnsavedActions } from "@/pages/BoardPage/components/wiki/BoardWikiUnsavedProvider";

export interface IWikiTitleProps {
    wiki: ProjectWiki.TModel;
}

const WikiTitle = memo(({ wiki }: IWikiTitleProps) => {
    const navigate = usePageNavigateRef();
    const { project, canEditWiki, isWikiEditing } = useBoardWiki();
    const [t] = useTranslation();
    const { markSectionDirty, resetSection, registerSectionSaveHandler, registerSectionCancelHandler } = useBoardWikiUnsavedActions();
    const { mutateAsync: changeWikiDetailsMutateAsync } = useChangeWikiDetails("title", { interceptToast: true });
    const title = wiki.useField("title");
    const forbidden = wiki.useField("forbidden");
    const canStartEditing = isWikiEditing && canEditWiki(wiki.uid) && !forbidden;
    const [draftTitle, setDraftTitle] = useState(title);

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

    const saveTitle = useCallback(async () => {
        const nextTitle = draftTitle.trim();
        const originalTitle = title.trim();

        if (!nextTitle || nextTitle === originalTitle) {
            setDraftTitle(title);
            resetSection("title");
            return;
        }

        const promise = changeWikiDetailsMutateAsync({
            project_uid: project.uid,
            wiki_uid: wiki.uid,
            title: nextTitle,
        });

        await Toast.Add.promise(promise, {
            loading: t("common.Changing..."),
            error: (error) => {
                const messageRef = { message: "" };
                const { handle } = setupApiErrorHandler(
                    {
                        [EHttpStatus.HTTP_403_FORBIDDEN]: {
                            after: () => navigate(ROUTES.BOARD.WIKI(project.uid)),
                        },
                    },
                    messageRef
                );

                handle(error);
                return messageRef.message;
            },
            success: () => t("successes.Title changed successfully."),
        });

        resetSection("title");
    }, [changeWikiDetailsMutateAsync, draftTitle, project, resetSection, title, wiki]);

    const cancelTitleEdit = useCallback(() => {
        setDraftTitle(title);
        resetSection("title");
    }, [resetSection, title]);

    const handleTitleValueChange = useCallback(
        (nextTitle: string) => {
            setDraftTitle(nextTitle);
            markSectionDirty("title", nextTitle.trim() !== title.trim());
            window.requestAnimationFrame(syncHeight);
        },
        [markSectionDirty, syncHeight, title]
    );

    useEffect(() => {
        if (isEditing) {
            return;
        }

        setDraftTitle(title);
    }, [isEditing, title]);

    useEffect(() => {
        if (!isWikiEditing) {
            setIsEditing(false);
            setDraftTitle(title);
            resetSection("title");
        }
    }, [isWikiEditing, resetSection, title]);

    useEffect(() => registerSectionSaveHandler("title", saveTitle), [registerSectionSaveHandler, saveTitle]);
    useEffect(() => registerSectionCancelHandler("title", cancelTitleEdit), [cancelTitleEdit, registerSectionCancelHandler]);

    useEffect(() => {
        if (isWikiEditing || !isEditing) {
            return;
        }

        setIsEditing(false);
    }, [isEditing, isWikiEditing]);

    return (
        <Box className="px-2 pb-2 pt-1">
            {!isEditing ? (
                <h1 className="min-h-10 border-b border-border/70 pb-3 text-2xl font-bold tracking-tight md:text-3xl">
                    <Flex className="min-w-0">
                        <span
                            className={cn(
                                "block min-w-0 overflow-hidden transition-[max-height] duration-200 ease-in-out",
                                isTitleWrapping ? "whitespace-normal break-all" : "truncate",
                                canStartEditing ? "cursor-text rounded-sm hover:bg-accent/40" : "cursor-default"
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
                </h1>
            ) : (
                <Collaborative.Textarea
                    ref={textareaRef}
                    collaborationType={EEditorCollaborationType.Wiki}
                    uid={wiki.uid}
                    section="title"
                    field="title"
                    className={cn(
                        "min-h-8 break-all rounded-none border-x-0 border-t-0 p-0 pb-px text-xl md:text-2xl",
                        "scrollbar-hide focus-visible:border-b-primary focus-visible:ring-0"
                    )}
                    resize="none"
                    style={{ height }}
                    defaultValue={title}
                    onValueChange={handleTitleValueChange}
                    onKeyDown={handleTitleKeyDown}
                />
            )}
        </Box>
    );
});

export default WikiTitle;
