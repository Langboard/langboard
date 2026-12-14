import Box from "@/components/base/Box";
import IconComponent from "@/components/base/IconComponent";
import Toast from "@/components/base/Toast";
import MoreMenu from "@/components/MoreMenu";
import useDeleteCardAttachment, { useCardAttachmentDeleteImpact } from "@/controllers/api/card/attachment/useDeleteCardAttachment";
import setupApiErrorHandler from "@/core/helpers/setupApiErrorHandler";
import { ModelRegistry } from "@/core/models/ModelRegistry";
import { useBoardCard } from "@/core/providers/BoardCardProvider";
import { useState } from "react";
import { useTranslation } from "react-i18next";

function BoardCardAttachmentMoreMenuDelete(): React.JSX.Element {
    const { projectUID, card, sharedClassNames } = useBoardCard();
    const { model: attachment } = ModelRegistry.ProjectCardAttachment.useContext();
    const [t] = useTranslation();
    const [isPopoverOpen, setIsPopoverOpen] = useState(false);
    const { mutateAsync: deleteCardAttachmentMutateAsync } = useDeleteCardAttachment({ interceptToast: true });
    const { data: impact, isLoading: isImpactLoading } = useCardAttachmentDeleteImpact(
        {
            project_uid: projectUID,
            card_uid: card.uid,
            attachment_uid: attachment.uid,
        },
        { enabled: isPopoverOpen }
    );

    const descriptionRefs = impact?.description_references ?? 0;
    const commentRefs = impact?.comment_references ?? [];
    const totalRefs = impact?.reference_count ?? descriptionRefs + commentRefs.length;

    const deleteAttachment = (endCallback: (shouldClose: bool) => void) => {
        const promise = deleteCardAttachmentMutateAsync({
            project_uid: projectUID,
            card_uid: card.uid,
            attachment_uid: attachment.uid,
            force: impact?.referenced ? true : undefined,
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
                return t("successes.File deleted successfully.");
            },
            finally: () => {
                endCallback(true);
            },
        });
    };

    return (
        <MoreMenu.PopoverItem
            modal
            menuName={t("common.Delete")}
            saveText={t("common.Delete")}
            contentProps={{ className: sharedClassNames.popoverContent }}
            saveButtonProps={{ variant: "destructive" }}
            onOpenChange={setIsPopoverOpen}
            onSave={deleteAttachment}
        >
            <Box mb="1" textSize={{ initial: "sm", sm: "base" }} weight="semibold">
                {t("ask.Are you sure you want to delete this file?")}
            </Box>
            {isImpactLoading && (
                <Box textSize="xs" className="text-muted-foreground">
                    {t("card.attachment.Checking references...", { defaultValue: "참조 여부를 확인하는 중..." })}
                </Box>
            )}
            {impact?.referenced && (
                <Box className="rounded-md border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs text-amber-900 dark:text-amber-200">
                    <div className="flex items-start gap-1.5 font-semibold">
                        <IconComponent icon="alert-triangle" size="4" className="mt-0.5 text-amber-600 dark:text-amber-400" />
                        <span>
                            {t("card.attachment.Referenced warning", {
                                count: totalRefs,
                                defaultValue: `이 파일은 현재 ${totalRefs}곳에서 참조 중입니다.`,
                            })}
                        </span>
                    </div>
                    <div className="mt-1.5 space-y-1 pl-5 text-[11px] opacity-90">
                        {descriptionRefs > 0 && (
                            <div>
                                {t("card.attachment.Description references", {
                                    count: descriptionRefs,
                                    defaultValue: `카드 설명: ${descriptionRefs}건`,
                                })}
                            </div>
                        )}
                        {commentRefs.length > 0 && (
                            <div className="space-y-1">
                                <div>
                                    {t("card.attachment.Comment references", {
                                        count: commentRefs.length,
                                        defaultValue: `댓글: ${commentRefs.length}건`,
                                    })}
                                </div>
                                <ul className="max-h-24 space-y-1 overflow-y-auto pl-2">
                                    {commentRefs.map((ref, idx) => {
                                        const author = ref.author ?? ref.author_name;
                                        const preview = ref.preview ?? ref.content_preview;
                                        return (
                                            <li key={ref.comment_uid ?? idx} className="truncate">
                                                • {author ? `${author}: ` : ""}
                                                {preview || t("card.Comment", { defaultValue: "댓글" })}
                                            </li>
                                        );
                                    })}
                                </ul>
                            </div>
                        )}
                    </div>
                </Box>
            )}
            <Box textSize="xs" className="text-muted-foreground">
                {t("card.attachment.Deleted files can be restored.", {
                    defaultValue: "삭제된 파일은 아래 '삭제된 파일' 영역에서 복구할 수 있습니다.",
                })}
            </Box>
        </MoreMenu.PopoverItem>
    );
}

export default BoardCardAttachmentMoreMenuDelete;
