import { useLocation } from "react-router";
import Button from "@/components/base/Button";
import Collapsible from "@/components/base/Collapsible";
import Flex from "@/components/base/Flex";
import IconComponent from "@/components/base/IconComponent";
import Toast from "@/components/base/Toast";
import ImagePreviewDialog from "@/components/ImagePreviewDialog";
import useChangeCardAttachmentOrder from "@/controllers/api/card/attachment/useChangeCardAttachmentOrder";
import { useDeletedCardAttachments, useRestoreCardAttachment } from "@/controllers/api/card/attachment/useDeleteCardAttachment";
import { singleDndHelpers } from "@/core/helpers/dnd";
import setupApiErrorHandler from "@/core/helpers/setupApiErrorHandler";
import useColumnReordered from "@/core/hooks/useColumnReordered";
import { ProjectCardAttachment } from "@/core/models";
import { useBoardCard } from "@/core/providers/BoardCardProvider";
import { EditorDataProvider } from "@/core/providers/EditorDataProvider";
import BoardCardAttachment, { SkeletonBoardCardAttachment } from "@/pages/BoardPage/components/card/attachment/BoardCardAttachment";
import {
    BOARD_CARD_ATTACHMENT_DND_SETTINGS,
    BOARD_CARD_ATTACHMENT_DND_SYMBOL_SET,
} from "@/pages/BoardPage/components/card/attachment/BoardCardAttachmentConstants";
import { Utils } from "@langboard/core/utils";
import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import invariant from "tiny-invariant";

export function SkeletonBoardCardAttachmentList() {
    return (
        <Flex direction="col" gap="2">
            <SkeletonBoardCardAttachment />
            <SkeletonBoardCardAttachment />
            <SkeletonBoardCardAttachment />
        </Flex>
    );
}

function BoardCardAttachmentList(): React.JSX.Element {
    const [t] = useTranslation();
    const { projectUID, card, currentUser, socket, viewportRef } = useBoardCard();
    const { mutate: changeCardAttachmentOrderMutate } = useChangeCardAttachmentOrder();
    const updater = useReducer((x) => x + 1, 0);
    const flatAttachments = ProjectCardAttachment.Model.useModels((model) => model.card_uid === card.uid, [card]);
    const attachmentsMap = useMemo<Record<string, ProjectCardAttachment.TModel>>(() => {
        const map: Record<string, ProjectCardAttachment.TModel> = {};
        flatAttachments.forEach((attachment) => {
            map[attachment.uid] = attachment;
        });
        return map;
    }, [flatAttachments]);
    const { columns: attachments } = useColumnReordered({
        type: "ProjectCardAttachment",
        topicId: card.uid,
        columns: flatAttachments,
        socket,
        updater,
    });
    const [isOpened, setIsOpened] = useState(false);
    const [isDeletedOpened, setIsDeletedOpened] = useState(false);
    const [restoringUID, setRestoringUID] = useState<string | null>(null);
    const { data: deletedAttachments = [], refetch: refetchDeletedAttachments } = useDeletedCardAttachments({
        project_uid: projectUID,
        card_uid: card.uid,
    });
    const { mutateAsync: restoreCardAttachmentMutateAsync } = useRestoreCardAttachment({ interceptToast: true });

    useEffect(() => {
        void refetchDeletedAttachments();
    }, [flatAttachments.length, refetchDeletedAttachments]);

    const handleRestoreAttachment = (attachmentUID: string) => {
        setRestoringUID(attachmentUID);
        const promise = restoreCardAttachmentMutateAsync({
            project_uid: projectUID,
            card_uid: card.uid,
            attachment_uid: attachmentUID,
        });

        Toast.Add.promise(promise, {
            loading: t("common.Restoring...", { defaultValue: "복구 중..." }),
            error: (error) => {
                const messageRef = { message: "" };
                const { handle } = setupApiErrorHandler({}, messageRef);
                handle(error);
                return messageRef.message;
            },
            success: () => {
                return t("card.attachment.File restored successfully.", { defaultValue: "파일이 복구되었습니다." });
            },
            finally: () => {
                setRestoringUID(null);
            },
        });
    };
    const location = useLocation();
    const targetUID = new URLSearchParams(location.search).get("attachment");
    useEffect(() => {
        if (attachments.findIndex((attachment) => attachment.uid === targetUID) >= 5) setIsOpened(true);
    }, [attachments, targetUID, location.key]);
    const [isPreviewOpened, setIsPreviewOpened] = useState(false);
    const initialPreviewIndex = useRef(0);

    const openPreview = (index: number) => {
        initialPreviewIndex.current = index;
        setIsPreviewOpened(true);
    };

    useEffect(() => {
        const scrollable = viewportRef.current;
        invariant(scrollable);

        const setupApiErrors = (error: unknown, undo: () => void) => {
            const { handle } = setupApiErrorHandler({
                code: {
                    after: undo,
                },
                wildcard: {
                    after: undo,
                },
            });

            handle(error);
        };

        return singleDndHelpers.root({
            rowsMap: attachmentsMap,
            symbolSet: BOARD_CARD_ATTACHMENT_DND_SYMBOL_SET,
            settings: BOARD_CARD_ATTACHMENT_DND_SETTINGS,
            scrollable,
            changeOrder: ({ rowUID, order, undo }) => {
                changeCardAttachmentOrderMutate(
                    { project_uid: projectUID, card_uid: card.uid, attachment_uid: rowUID, order },
                    {
                        onError: (error) => setupApiErrors(error, undo),
                    }
                );
            },
        });
    }, [attachmentsMap, card, changeCardAttachmentOrderMutate, projectUID]);

    return (
        <>
            <Flex direction="col">
                {attachments.slice(0, 5).map((attachment, i) => (
                    <BoardCardAttachment
                        key={`board-card-${card.uid}-attachment-${attachment.uid}`}
                        attachment={attachment}
                        openPreview={() => openPreview(i)}
                    />
                ))}
            </Flex>
            {attachments.length > 5 && (
                <Collapsible.Root open={isOpened} onOpenChange={setIsOpened}>
                    <Collapsible.Content asChild>
                        <Flex direction="col" mt="2">
                            {attachments.slice(5).map((attachment, i) => (
                                <BoardCardAttachment
                                    key={`board-card-${card.uid}-attachment-${attachment.uid}`}
                                    attachment={attachment}
                                    openPreview={() => openPreview(i + 5)}
                                />
                            ))}
                        </Flex>
                    </Collapsible.Content>
                    <Flex justify="start" mt="2">
                        <Collapsible.Trigger asChild>
                            <Button size="sm" variant="secondary">
                                {t(`card.${isOpened ? "Show fewer attachments" : "Show all attachments ({attachments} hidden)"}`, {
                                    attachments: attachments.length - 5,
                                })}
                            </Button>
                        </Collapsible.Trigger>
                    </Flex>
                </Collapsible.Root>
            )}

            {deletedAttachments.length > 0 && (
                <Collapsible.Root open={isDeletedOpened} onOpenChange={setIsDeletedOpened} className="mt-3">
                    <Collapsible.Trigger asChild>
                        <Button size="sm" variant="ghost" className="h-7 gap-1.5 px-2 text-xs text-muted-foreground hover:text-foreground">
                            <IconComponent icon={isDeletedOpened ? "chevron-down" : "chevron-right"} size="3.5" />
                            <span>{t("card.attachment.Deleted files", { defaultValue: "삭제된 파일" })}</span>
                            <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                                {deletedAttachments.length}
                            </span>
                        </Button>
                    </Collapsible.Trigger>
                    <Collapsible.Content asChild>
                        <Flex direction="col" gap="1.5" mt="1.5" className="rounded-lg border border-dashed bg-muted/30 p-2">
                            {deletedAttachments.map((item) => (
                                <Flex
                                    key={`board-card-${card.uid}-deleted-attachment-${item.uid}`}
                                    items="center"
                                    justify="between"
                                    gap="2"
                                    className="rounded-md px-2 py-1 text-xs hover:bg-muted/60"
                                >
                                    <span className="min-w-0 flex-1 truncate text-muted-foreground line-through" title={item.name}>
                                        {item.name}
                                    </span>
                                    <Button
                                        size="sm"
                                        variant="outline"
                                        className="h-6 shrink-0 gap-1 px-2 text-[11px]"
                                        disabled={restoringUID === item.uid}
                                        onClick={() => handleRestoreAttachment(item.uid)}
                                    >
                                        <IconComponent icon="rotate-ccw" size="3" />
                                        {t("common.Restore", { defaultValue: "복구" })}
                                    </Button>
                                </Flex>
                            ))}
                        </Flex>
                    </Collapsible.Content>
                </Collapsible.Root>
            )}

            {!Utils.Type.isUndefined(window) &&
                isPreviewOpened &&
                createPortal(
                    <EditorDataProvider
                        currentUser={currentUser}
                        mentionables={[]}
                        editorType="view"
                        form={{ project_uid: projectUID, card_uid: card.uid }}
                    >
                        <ImagePreviewDialog
                            files={attachments.map((attachment) => ({ name: attachment.name, url: attachment.url }))}
                            initialIndex={initialPreviewIndex.current}
                            onClose={() => setIsPreviewOpened(false)}
                        />
                    </EditorDataProvider>,
                    document.body
                )}
        </>
    );
}

export default BoardCardAttachmentList;
