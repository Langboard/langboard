import Box from "@/components/base/Box";
import Button from "@/components/base/Button";
import Flex from "@/components/base/Flex";
import Input from "@/components/base/Input";
import Popover from "@/components/base/Popover";
import SubmitButton from "@/components/base/SubmitButton";
import Toast from "@/components/base/Toast";
import useApplyOrchestrationWorkflowTemplate from "@/controllers/api/board/orchestration/useApplyOrchestrationWorkflowTemplate";
import useDeleteProject from "@/controllers/api/board/settings/useDeleteProject";
import useCopyProjectAsTemplate from "@/controllers/api/board/settings/useCopyProjectAsTemplate";
import useProjectLifecycleAction, {
    TProjectLifecycleAction,
} from "@/controllers/api/board/settings/useProjectLifecycleAction";
import { deleteProjectModel } from "@/core/helpers/ModelHelper";
import setupApiErrorHandler from "@/core/helpers/setupApiErrorHandler";
import { usePageNavigateRef } from "@/core/hooks/usePageNavigate";
import { useBoardSettings } from "@/core/providers/BoardSettingsProvider";
import { ROUTES } from "@/core/routing/constants";
import { ESocketTopic } from "@langboard/core/enums";
import { memo, useState } from "react";
import { useTranslation } from "react-i18next";

const BoardSettingsOther = memo(() => {
    const navigate = usePageNavigateRef();
    const { currentUser, project } = useBoardSettings();
    const isAdmin = currentUser.useField("is_admin");
    const projectTitle = project.useField("title") ?? "";
    const archivedAt = project.useField("archived_at");
    const trashedAt = project.useField("trashed_at");
    const isArchived = Boolean(archivedAt && !trashedAt);
    const isTrashed = Boolean(trashedAt);
    const [isValidating, setIsValidating] = useState(false);
    const [isApplyingWorkflow, setIsApplyingWorkflow] = useState(false);
    const [isOpened, setIsOpened] = useState(false);
    const [isTrashOpen, setIsTrashOpen] = useState(false);
    const [confirmTitle, setConfirmTitle] = useState("");
    const [isTemplateOpen, setIsTemplateOpen] = useState(false);
    const [templateName, setTemplateName] = useState("");
    const [t] = useTranslation();
    const { mutateAsync } = useDeleteProject({ interceptToast: true });
    const { mutateAsync: runLifecycleAction, isPending: isLifecyclePending } = useProjectLifecycleAction({
        interceptToast: true,
    });
    const { mutateAsync: copyAsTemplate, isPending: isCopyingTemplate } = useCopyProjectAsTemplate({ interceptToast: true });
    const { mutateAsync: applyWorkflowTemplateMutateAsync } = useApplyOrchestrationWorkflowTemplate({ interceptToast: true });

    const applyWorkflowTemplate = () => {
        if (isApplyingWorkflow) {
            return;
        }

        setIsApplyingWorkflow(true);

        const promise = applyWorkflowTemplateMutateAsync({
            project_uid: project.uid,
        });

        Toast.Add.promise(promise, {
            loading: t("common.Updating..."),
            error: (error) => {
                const messageRef = { message: "" };
                const { handle } = setupApiErrorHandler({}, messageRef);

                handle(error);
                return messageRef.message;
            },
            success: () => t("successes.Orchestration workflow applied successfully."),
            finally: () => {
                setIsApplyingWorkflow(false);
            },
        });
    };

    const handleLifecycleAction = (action: TProjectLifecycleAction, confirmedTitle?: string) => {
        if (isValidating || isLifecyclePending) {
            return;
        }
        setIsValidating(true);
        const promise = runLifecycleAction({
            project_uid: project.uid,
            action,
            confirmed_title: confirmedTitle,
        });
        Toast.Add.promise(promise, {
            loading: t("common.Updating..."),
            error: (error) => {
                const messageRef = { message: "" };
                const { handle } = setupApiErrorHandler({}, messageRef);
                handle(error);
                return messageRef.message;
            },
            success: (res) => {
                project.update({
                    archived_at: res.project.archived_at ?? null,
                    trashed_at: res.project.trashed_at ?? null,
                });
                setConfirmTitle("");
                setIsTrashOpen(false);
                if (action === "archive") {
                    return t("project.settings.Project archived.");
                }
                if (action === "trash") {
                    setTimeout(() => {
                        navigate(ROUTES.DASHBOARD.PROJECTS.ALL, { replace: true });
                    }, 0);
                    return t("project.settings.Project moved to trash.");
                }
                return t("project.settings.Project restored.");
            },
            finally: () => {
                setIsValidating(false);
            },
        });
    };

    const deleteProject = () => {
        if (isValidating) {
            return;
        }

        setIsValidating(true);

        const promise = mutateAsync({
            project_uid: project.uid,
            confirmed_title: confirmTitle.trim() || undefined,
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
                deleteProjectModel(ESocketTopic.Board, project.uid);
                setTimeout(() => {
                    navigate(ROUTES.DASHBOARD.PROJECTS.ALL, { replace: true });
                }, 0);
                return t("successes.Project deleted successfully.");
            },
            finally: () => {
                setIsValidating(false);
                setIsOpened(false);
            },
        });
    };

    const changeOpenState = (opened: bool) => {
        if (isValidating) {
            return;
        }

        setIsOpened(opened);
    };

    const createTemplate = async () => {
        const name = templateName.trim();
        if (!name) return;
        await copyAsTemplate({ project_uid: project.uid, name });
        Toast.Add.success(t("successes.Project copied as a template."));
        setTemplateName("");
        setIsTemplateOpen(false);
    };

    return (
        <Flex direction="col" py="4" gap="4" items="end">
            {isAdmin && (
                <Popover.Root open={isTemplateOpen} onOpenChange={setIsTemplateOpen}>
                    <Popover.Trigger asChild>
                        <Button variant="outline" size="sm">
                            {t("project.settings.Copy as template")}
                        </Button>
                    </Popover.Trigger>
                    <Popover.Content>
                        <Flex direction="col" gap="2">
                            <Box weight="semibold">{t("project.settings.Template name")}</Box>
                            <Input value={templateName} onChange={(event) => setTemplateName(event.target.value)} autoFocus />
                            <SubmitButton
                                type="button"
                                size="sm"
                                disabled={!templateName.trim()}
                                isValidating={isCopyingTemplate}
                                onClick={createTemplate}
                            >
                                {t("common.Create")}
                            </SubmitButton>
                        </Flex>
                    </Popover.Content>
                </Popover.Root>
            )}
            <SubmitButton
                type="button"
                variant="secondary"
                size="sm"
                onClick={applyWorkflowTemplate}
                isValidating={isApplyingWorkflow}
                disabled={isValidating || isArchived || isTrashed}
            >
                {t("project.settings.Apply orchestration workflow")}
            </SubmitButton>
            {isArchived || isTrashed ? (
                <SubmitButton
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => handleLifecycleAction("restore")}
                    isValidating={isLifecyclePending}
                    disabled={isValidating}
                >
                    {t("project.settings.Restore project")}
                </SubmitButton>
            ) : (
                <SubmitButton
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => handleLifecycleAction("archive")}
                    isValidating={isLifecyclePending}
                    disabled={isValidating}
                >
                    {t("project.settings.Archive project")}
                </SubmitButton>
            )}
            {!isTrashed && (
                <Popover.Root
                    open={isTrashOpen}
                    onOpenChange={(opened) => {
                        if (!isValidating) {
                            setIsTrashOpen(opened);
                            if (!opened) setConfirmTitle("");
                        }
                    }}
                >
                    <Popover.Trigger asChild>
                        <Button variant="outline" size="sm">
                            {t("project.settings.Move to trash")}
                        </Button>
                    </Popover.Trigger>
                    <Popover.Content>
                        <Box mb="1" textSize="sm" weight="semibold">
                            {t("project.settings.Move to trash")}
                        </Box>
                        <Box mb="2" textSize="xs" className="text-muted-foreground">
                            {t("project.settings.Trash retention notice")}
                        </Box>
                        <Input
                            value={confirmTitle}
                            placeholder={projectTitle}
                            onChange={(event) => setConfirmTitle(event.target.value)}
                            autoFocus
                        />
                        <Flex items="center" justify="end" gap="1" mt="2">
                            <Button
                                type="button"
                                variant="secondary"
                                size="sm"
                                disabled={isValidating}
                                onClick={() => {
                                    setIsTrashOpen(false);
                                    setConfirmTitle("");
                                }}
                            >
                                {t("common.Cancel")}
                            </Button>
                            <SubmitButton
                                type="button"
                                variant="destructive"
                                size="sm"
                                disabled={confirmTitle.trim() !== projectTitle.trim()}
                                onClick={() => handleLifecycleAction("trash", confirmTitle.trim())}
                                isValidating={isValidating}
                            >
                                {t("project.settings.Move to trash")}
                            </SubmitButton>
                        </Flex>
                    </Popover.Content>
                </Popover.Root>
            )}
            <Popover.Root
                open={isOpened}
                onOpenChange={(opened) => {
                    changeOpenState(opened);
                    if (!opened) setConfirmTitle("");
                }}
            >
                <Popover.Trigger asChild>
                    <Button variant="destructive" size="sm">
                        {t("project.settings.Delete project")}
                    </Button>
                </Popover.Trigger>
                <Popover.Content>
                    <Box mb="1" textSize={{ initial: "sm", sm: "base" }} weight="semibold" className="text-center">
                        {t("ask.Are you sure you want to delete this project?")}
                    </Box>
                    <Box maxW="full" textSize="sm" weight="bold" className="text-center text-red-500">
                        {t("common.deleteDescriptions.All data will be lost.")}
                    </Box>
                    <Box maxW="full" textSize="sm" weight="bold" className="text-center text-red-500">
                        {t("common.deleteDescriptions.This action cannot be undone.")}
                    </Box>
                    <Box mt="2">
                        <Input
                            value={confirmTitle}
                            placeholder={projectTitle}
                            onChange={(event) => setConfirmTitle(event.target.value)}
                        />
                    </Box>
                    <Flex items="center" justify="end" gap="1" mt="2">
                        <Button
                            type="button"
                            variant="secondary"
                            size="sm"
                            disabled={isValidating}
                            onClick={() => {
                                setIsOpened(false);
                                setConfirmTitle("");
                            }}
                        >
                            {t("common.Cancel")}
                        </Button>
                        <SubmitButton
                            type="button"
                            variant="destructive"
                            size="sm"
                            disabled={confirmTitle.trim() !== projectTitle.trim()}
                            onClick={deleteProject}
                            isValidating={isValidating}
                        >
                            {t("common.Delete")}
                        </SubmitButton>
                    </Flex>
                </Popover.Content>
            </Popover.Root>
        </Flex>
    );
});

export default BoardSettingsOther;
