import Box from "@/components/base/Box";
import Button from "@/components/base/Button";
import Flex from "@/components/base/Flex";
import Skeleton from "@/components/base/Skeleton";
import Toast from "@/components/base/Toast";
import { TEditor } from "@/components/Editor/editor-kit";
import { PlateEditor } from "@/components/Editor/lazy-plate-editor";
import { sanitizeEditorContent } from "@/components/Editor/utils";
import {
    mapViewerTextSelection,
    mapWikiSecretSelection,
    type WikiSecretSelection,
    wikiMarkdownRevision,
} from "@/components/Editor/wiki-secret-selection";
import { SECRET_REFERENCE_KEY } from "@/components/Editor/plugins/secret-reference-base";
import { api } from "@/core/helpers/Api";
import { KeyRoundIcon, LockIcon, ShieldCheckIcon } from "lucide-react";
import useConvertWikiSelectionToSecret from "@/controllers/api/wiki/useConvertWikiSelectionToSecret";
import useChangeWikiDetails from "@/controllers/api/wiki/useChangeWikiDetails";
import useCreateWikiLinkedCard from "@/controllers/api/wiki/useCreateWikiLinkedCard";
import useBoardUIWikiDeletedHandlers from "@/controllers/socket/wiki/useBoardUIWikiDeletedHandlers";
import useCardDeletedHandlers from "@/controllers/socket/card/useCardDeletedHandlers";
import setupApiErrorHandler from "@/core/helpers/setupApiErrorHandler";
import { usePageNavigateRef } from "@/core/hooks/usePageNavigate";
import useSwitchSocketHandlers from "@/core/hooks/useSwitchSocketHandlers";
import useAuthStore from "@/core/stores/AuthStore";
import { BotModel, ProjectWiki } from "@/core/models";
import { useBoardWiki } from "@/core/providers/BoardWikiProvider";
import { ROUTES } from "@/core/routing/constants";
import { cn } from "@/core/utils/ComponentUtils";
import { useBoardWikiUnsavedActions } from "@/pages/BoardPage/components/wiki/BoardWikiUnsavedProvider";
import WikiPrivateOption, { SkeletonWikiPrivateOption } from "@/pages/BoardPage/components/wiki/WikiPrivateOption";
import WikiTitle from "@/pages/BoardPage/components/wiki/WikiTitle";
import { EEditorType } from "@langboard/core/constants";
import { EHttpStatus } from "@langboard/core/enums";
import { ProjectRole } from "@/core/models/roles";
import useRoleActionFilter from "@/core/hooks/useRoleActionFilter";
import { AIChatPlugin, AIPlugin } from "@platejs/ai/react";
import { YjsPlugin } from "@platejs/yjs/react";
import { memo, type PointerEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

export interface IWikiContentProps {
    wiki: ProjectWiki.TModel;
}

export function SkeletonWikiContent() {
    return (
        <Box mt="2">
            <SkeletonWikiPrivateOption />
            <Box p="2">
                <Skeleton h="8" className="w-2/3 md:w-1/3" />
            </Box>
            <Box position="relative" px="6" py="3" className="min-h-[calc(100vh_-_theme(spacing.56))]">
                <Skeleton position="absolute" className="h-3/5 w-4/5 md:w-3/5" />
            </Box>
        </Box>
    );
}

const WikiContent = memo(({ wiki }: IWikiContentProps) => {
    const navigate = usePageNavigateRef();
    const {
        project,
        wikis: flatWikis,
        socket,
        projectMembers,
        currentUser,
        changeTab,
        canEditWiki,
        isWikiEditing,
        setIsWikiEditing,
    } = useBoardWiki();
    const [t] = useTranslation();
    const {
        markSectionDirty,
        resetSection,
        getHasUnsavedChanges,
        registerSectionSaveHandler,
        registerSectionCancelHandler,
        saveDirtySections,
        cancelDirtySections,
    } = useBoardWikiUnsavedActions();
    const { mutateAsync: changeWikiDetailsMutateAsync } = useChangeWikiDetails("content", { interceptToast: true });
    const isPublic = wiki.useField("is_public");
    const assignedMembers = wiki.useForeignFieldArray("assigned_members");
    const bots = BotModel.Model.useModels(() => true);
    const wikis = useMemo(() => flatWikis.filter((w) => w.uid !== wiki.uid), [flatWikis, wiki]);
    const mentionables = useMemo(
        () => [...(isPublic ? projectMembers : assignedMembers), ...bots],
        [isPublic, assignedMembers, projectMembers, bots]
    );
    const content = wiki.useField("content");
    const generation = wiki.useField("editor_generation");
    const capturedSource = useRef({ generation, content: content?.content ?? "" });
    const linkedCardUID = wiki.useField("linked_card_uid");
    const roleActions = project.useField("current_auth_role_actions");
    const { hasRoleAction } = useRoleActionFilter(roleActions);
    const { mutateAsync: createLinkedCard, isPending: isCreatingLinkedCard } = useCreateWikiLinkedCard({ interceptToast: true });
    const canStartEditing = canEditWiki(wiki.uid);
    const canCreateLinkedCard = hasRoleAction(ProjectRole.EAction.CardUpdate);
    const editorRef = useRef<TEditor>(null);
    const viewerContentRef = useRef<HTMLDivElement>(null);
    const viewerSecretBarRef = useRef<HTMLDivElement>(null);
    const [isEditing, setIsEditing] = useState(false);
    const [isSaving, setIsSaving] = useState(false);
    const [secretReload, setSecretReload] = useState(0);
    const [secretPending, setSecretPending] = useState(false);
    const [insertSecretOpen, setInsertSecretOpen] = useState(false);
    const [boardSecrets, setBoardSecrets] = useState<Array<{ name: string; uri: string }>>([]);
    const [boardSecretsLoading, setBoardSecretsLoading] = useState(false);
    const [redactBusy, setRedactBusy] = useState(false);

    const openInsertSecretPicker = useCallback(async () => {
        if (insertSecretOpen) {
            setInsertSecretOpen(false);
            return;
        }
        setInsertSecretOpen(true);
        setBoardSecretsLoading(true);
        try {
            const { data } = await api.get(`/board/${project.uid}/secrets`, { params: { limit: 50 } });
            const items = Array.isArray(data?.items)
                ? data.items
                      .filter((it: { state?: string; uri?: string; name?: string }) => it?.state === "active" && it?.uri && it?.name)
                      .map((it: { name: string; uri: string }) => ({ name: it.name, uri: it.uri }))
                : [];
            setBoardSecrets(items);
        } catch {
            setBoardSecrets([]);
        } finally {
            setBoardSecretsLoading(false);
        }
    }, [insertSecretOpen, project.uid]);

    const handleInsertSecret = useCallback((item: { name: string; uri: string }) => {
        const editor = editorRef.current;
        if (!editor) return;
        editor.tf.insertNodes({
            type: SECRET_REFERENCE_KEY,
            uri: item.uri,
            label: item.name,
            children: [{ text: "" }],
        });
        setInsertSecretOpen(false);
    }, []);

    const handleRedactHistory = useCallback(async () => {
        if (redactBusy) return;
        setRedactBusy(true);
        try {
            const { data } = await api.post(`/board/${project.uid}/wiki/${wiki.uid}/redact-history`);
            const redacted = Number(data?.redacted_activities ?? 0);
            Toast.Add.success(
                redacted > 0
                    ? t("settings.interfaceText.Masked records", { total: redacted })
                    : t("settings.interfaceText.No exposed secrets")
            );
        } catch {
            Toast.Add.error(t("settings.interfaceText.Mask failed"));
        } finally {
            setRedactBusy(false);
        }
    }, [project.uid, redactBusy, wiki.uid]);
    const [viewerSelection, setViewerSelection] = useState<{
        selection: WikiSecretSelection;
        top: number;
        left: number;
    } | null>(null);
    const [viewerSecretPromptOpen, setViewerSecretPromptOpen] = useState(false);
    const [viewerSecretName, setViewerSecretName] = useState("");
    const secretPendingRef = useRef(false);
    const editEpoch = useRef(0);
    const selectionChanged = useCallback(() => {
        editEpoch.current += 1;
    }, []);
    const alive = useRef(true);
    useEffect(() => {
        alive.current = true;
        return () => {
            alive.current = false;
        };
    }, []);
    const secretContext = useRef({ wiki, project, isEditing, isSaving, canStartEditing });
    secretContext.current = { wiki, project, isEditing, isSaving, canStartEditing };
    const { mutateAsync: convertSelection } = useConvertWikiSelectionToSecret();
    const convertViewerSecretSelection = useCallback(
        async (name: string, selection: WikiSecretSelection) => {
            const trimmed = name.trim();
            if (!trimmed || secretPendingRef.current || isEditing || isSaving || !canStartEditing) {
                return;
            }
            const source = wiki.content?.content ?? "";
            const auth = useAuthStore.getState();
            const actor = auth.currentUser?.uid;
            const session = auth.getSessionVersion();
            const identity = auth.getIdentityVersion();
            const token = auth.getToken();
            const isCurrent = () =>
                useAuthStore.getState().currentUser?.uid === actor &&
                useAuthStore.getState().getSessionVersion() === session &&
                useAuthStore.getState().getIdentityVersion() === identity &&
                useAuthStore.getState().getToken() === token &&
                alive.current &&
                secretContext.current.wiki === wiki &&
                secretContext.current.project === project &&
                !secretContext.current.isEditing &&
                !secretContext.current.isSaving &&
                secretContext.current.canStartEditing;

            secretPendingRef.current = true;
            setSecretPending(true);
            try {
                const expected_revision = await wikiMarkdownRevision(source);
                if (!isCurrent() || wiki.content?.content !== source) return;
                const authoritativeContent = await convertSelection({
                    form: { project_uid: project.uid, wiki_uid: wiki.uid, expected_revision, name: trimmed, selection },
                    isCurrent,
                });
                if (!isCurrent() || (wiki.content?.content !== source && wiki.content?.content !== authoritativeContent.content.content)) return;
                wiki.content = authoritativeContent.content;
                wiki.editor_generation = authoritativeContent.editor_generation;
                window.getSelection()?.removeAllRanges();
                setViewerSelection(null);
                setViewerSecretPromptOpen(false);
                setViewerSecretName("");
                setSecretReload((value) => value + 1);
                Toast.Add.success(t("wiki.secretSelection.success"));
            } catch {
                if (alive.current) Toast.Add.error(t("wiki.secretSelection.failed"));
            } finally {
                secretPendingRef.current = false;
                if (alive.current) setSecretPending(false);
            }
        },
        [wiki, project, isEditing, isSaving, canStartEditing, convertSelection, t]
    );

    useEffect(() => {
        if (isEditing || !canStartEditing) {
            setViewerSelection(null);
            setViewerSecretPromptOpen(false);
            setViewerSecretName("");
            return;
        }
        const updateViewerSelection = () => {
            if (viewerSecretPromptOpen || secretPendingRef.current) return;
            const container = viewerContentRef.current;
            const domSelection = window.getSelection();
            if (!container || !domSelection || domSelection.isCollapsed || domSelection.rangeCount === 0) {
                setViewerSelection(null);
                return;
            }
            const range = domSelection.getRangeAt(0);
            if (!container.contains(range.startContainer) || !container.contains(range.endContainer)) {
                setViewerSelection(null);
                return;
            }
            const selectedText = domSelection.toString();
            const source = wiki.content?.content ?? "";
            let before = "";
            let after = "";
            if (range.startContainer.nodeType === Node.TEXT_NODE) {
                before = (range.startContainer.textContent ?? "").slice(0, range.startOffset);
            }
            if (range.endContainer.nodeType === Node.TEXT_NODE) {
                after = (range.endContainer.textContent ?? "").slice(range.endOffset);
            }
            const mapped = mapViewerTextSelection(selectedText, source, { before, after });
            if (!mapped) {
                setViewerSelection(null);
                return;
            }
            const rect = range.getBoundingClientRect();
            if (!rect || (rect.width === 0 && rect.height === 0)) {
                setViewerSelection(null);
                return;
            }
            const clampedLeft = Math.max(120, Math.min(window.innerWidth - 140, rect.left + rect.width / 2));
            const clampedTop = Math.max(56, rect.top - 44);
            setViewerSelection({ selection: mapped, top: clampedTop, left: clampedLeft });
        };

        document.addEventListener("selectionchange", updateViewerSelection);
        window.addEventListener("scroll", updateViewerSelection, true);
        return () => {
            document.removeEventListener("selectionchange", updateViewerSelection);
            window.removeEventListener("scroll", updateViewerSelection, true);
        };
    }, [isEditing, canStartEditing, viewerSecretPromptOpen, wiki, content]);

    const convertSecretSelection = useCallback(
        async (name: string) => {
            const editor = editorRef.current;
            if (!editor || secretPendingRef.current || !isEditing || isSaving || !canStartEditing) {
                Toast.Add.error(t("wiki.secretSelection.saveFirst"));
                return;
            }
            const source = wiki.content?.content ?? "";
            const selection = !getHasUnsavedChanges() ? mapWikiSecretSelection(editor, source) : null;
            if (!selection) {
                // Direct editor-side conversion fallback: works on unsaved edits, table cells, and special-char passwords.
                const selectedText = editor.selection ? editor.api.string(editor.selection) : "";
                if (!selectedText || !selectedText.trim() || /[\n\r]/.test(selectedText) || selectedText.includes("secret://")) {
                    Toast.Add.error(t("wiki.secretSelection.unsupported"));
                    return;
                }
                secretPendingRef.current = true;
                setSecretPending(true);
                try {
                    const { data } = await api.post(`/board/${project.uid}/secrets/direct`, {
                        name: name.trim(),
                        value: selectedText,
                    });
                    const ref = data?.reference as { uri?: string; name?: string } | undefined;
                    if (!ref?.uri) throw new Error("Missing created secret reference");
                    editor.tf.delete();
                    editor.tf.insertNodes({
                        type: SECRET_REFERENCE_KEY,
                        uri: ref.uri,
                        label: ref.name ?? name.trim(),
                        children: [{ text: "" }],
                    } as never);
                    Toast.Add.success(
                        t("wiki.secretSelection.convertedInEditor", {
                            defaultValue: "시크릿으로 변환되었습니다. 상단 저장 버튼을 눌러 위키에 반영하세요.",
                        })
                    );
                } catch {
                    Toast.Add.error(
                        t("wiki.secretSelection.directFailed", {
                            defaultValue: "시크릿 변환에 실패했습니다. 이름 규칙(소문자·숫자·_·-·/)을 확인하세요.",
                        })
                    );
                } finally {
                    secretPendingRef.current = false;
                    setSecretPending(false);
                }
                return;
            }
            const auth = useAuthStore.getState();
            const actor = auth.currentUser?.uid;
            const session = auth.getSessionVersion();
            const identity = auth.getIdentityVersion();
            const token = auth.getToken();
            const epoch = editEpoch.current;
            const selectedRange = JSON.stringify(editor.selection);
            const value = JSON.stringify(editor.children);
            const isCurrent = () =>
                useAuthStore.getState().currentUser?.uid === actor &&
                useAuthStore.getState().getSessionVersion() === session &&
                useAuthStore.getState().getIdentityVersion() === identity &&
                useAuthStore.getState().getToken() === token &&
                alive.current &&
                secretContext.current.wiki === wiki &&
                secretContext.current.project === project &&
                secretContext.current.isEditing &&
                !secretContext.current.isSaving &&
                secretContext.current.canStartEditing &&
                !getHasUnsavedChanges() &&
                editEpoch.current === epoch &&
                editorRef.current === editor &&
                JSON.stringify(editor.selection) === selectedRange &&
                JSON.stringify(editor.children) === value;
            secretPendingRef.current = true;
            setSecretPending(true);
            const editorGeneration = wiki.editor_generation;
            const collaboration = editor.getApi(YjsPlugin).yjs;
            let converted = false;
            try {
                const expected_revision = await wikiMarkdownRevision(source);
                if (!isCurrent() || wiki.content?.content !== source) return;
                // Release this provider. The server still rejects if another editor remains,
                // or if this request arrives before the asynchronous disconnect completes.
                collaboration?.disconnect("hocuspocus");
                const authoritativeContent = await convertSelection({
                    form: { project_uid: project.uid, wiki_uid: wiki.uid, expected_revision, name, selection },
                    isCurrent,
                });
                if (!isCurrent() || (wiki.content?.content !== source && wiki.content?.content !== authoritativeContent.content.content)) return;
                converted = true;
                wiki.content = authoritativeContent.content;
                wiki.editor_generation = authoritativeContent.editor_generation;
                resetSection("content");
                setIsEditing(false);
                setSecretReload((value) => value + 1);
                Toast.Add.success(t("wiki.secretSelection.success"));
            } catch {
                // Present fixed text only; never expose host error payloads.
                if (alive.current) Toast.Add.error(t("wiki.secretSelection.failed"));
            } finally {
                if (!converted && alive.current && editorRef.current === editor && wiki.editor_generation === editorGeneration) {
                    collaboration?.connect("hocuspocus");
                }
                secretPendingRef.current = false;
                if (alive.current) setSecretPending(false);
            }
        },
        [wiki, project, isEditing, isSaving, canStartEditing, getHasUnsavedChanges, convertSelection, resetSection, t]
    );
    const stopEditing = useCallback(() => {
        if (!editorRef.current) {
            return;
        }

        const aiTransforms = editorRef.current.getTransforms(AIPlugin);
        const aiChatApi = editorRef.current.getApi(AIChatPlugin);
        aiChatApi.aiChat.stop();
        aiTransforms.ai.undo();
        aiChatApi.aiChat.hide();
    }, []);
    const handleEditorChange = useCallback(
        (editor: TEditor) => {
            const hasContentChange = editor.operations.some((operation) => operation.type !== "set_selection");
            if (!hasContentChange) {
                return;
            }

            editEpoch.current += 1;
            markSectionDirty("content", true);
        },
        [markSectionDirty]
    );
    const handleSave = useCallback(async () => {
        editEpoch.current += 1;
        editorRef.current?.tf.deselect();
        const nextContent = sanitizeEditorContent(editorRef.current?.api.markdown.serialize() ?? content?.content ?? "");
        const originalContent = sanitizeEditorContent(content?.content ?? "");

        if (nextContent === originalContent) {
            resetSection("content");
            setIsEditing(false);
            return;
        }

        // Capture lineage before asynchronous hashing; never relabel an old editor.
        const base = capturedSource.current;
        const expected_revision = await wikiMarkdownRevision(base.content);
        const promise = changeWikiDetailsMutateAsync({
            project_uid: project.uid,
            wiki_uid: wiki.uid,
            editor_generation: base.generation,
            expected_revision,
            content: {
                ...(content ?? {}),
                content: nextContent,
            },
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
            success: () => {
                capturedSource.current = { generation: base.generation, content: nextContent };
                resetSection("content");
                setIsEditing(false);
                return t("successes.Content changed successfully.");
            },
        }).unwrap();
    }, [changeWikiDetailsMutateAsync, content, project, resetSection, wiki]);
    const handleCancel = useCallback(() => {
        if (!isEditing) {
            return;
        }

        resetSection("content");
        stopEditing();
        setIsEditing(false);
    }, [isEditing, resetSection, stopEditing]);
    const boardUIWikiDeletedHandlers = useMemo(
        () =>
            useBoardUIWikiDeletedHandlers({
                projectUID: project.uid,
                wiki,
                callback: () => {
                    navigate(ROUTES.BOARD.WIKI(project.uid));
                },
            }),
        []
    );
    const linkedCardDeletedHandler = useMemo(
        () =>
            linkedCardUID
                ? useCardDeletedHandlers({
                      projectUID: project.uid,
                      cardUID: linkedCardUID,
                      callback: () => {
                          wiki.linked_card_uid = undefined;
                      },
                  })
                : null,
        [linkedCardUID, project, wiki]
    );
    const wikiSocketHandlers = useMemo(
        () => (linkedCardDeletedHandler ? [boardUIWikiDeletedHandlers, linkedCardDeletedHandler] : [boardUIWikiDeletedHandlers]),
        [boardUIWikiDeletedHandlers, linkedCardDeletedHandler]
    );

    useSwitchSocketHandlers({
        socket,
        handlers: wikiSocketHandlers,
        dependencies: wikiSocketHandlers,
    });

    useEffect(() => {
        if (!isWikiEditing && isEditing && !getHasUnsavedChanges()) {
            stopEditing();
            setIsEditing(false);
        }
    }, [getHasUnsavedChanges, isEditing, isWikiEditing, stopEditing]);

    useEffect(() => {
        capturedSource.current = { generation, content: wiki.content?.content ?? "" };
        resetSection("content");
        setIsEditing(false);
    }, [generation, wiki, resetSection]);

    const handleStartEditing = useCallback(
        (e: PointerEvent<HTMLDivElement>) => {
            if (!isWikiEditing || !canStartEditing || isEditing) {
                return;
            }

            e.preventDefault();
            e.stopPropagation();

            capturedSource.current = { generation: wiki.editor_generation, content: wiki.content?.content ?? "" };
            requestAnimationFrame(() => {
                setIsEditing(true);
            });
        },
        [canStartEditing, isEditing, isWikiEditing]
    );

    useEffect(() => registerSectionSaveHandler("content", handleSave), [handleSave, registerSectionSaveHandler]);
    useEffect(() => registerSectionCancelHandler("content", handleCancel), [handleCancel, registerSectionCancelHandler]);

    const enterEditMode = useCallback(() => {
        if (!canStartEditing) {
            return;
        }

        setIsWikiEditing(true);
    }, [canStartEditing, setIsWikiEditing]);

    const handleSaveEditing = useCallback(async () => {
        if (isSaving) {
            return;
        }

        setIsSaving(true);

        try {
            if (getHasUnsavedChanges()) {
                const isSaved = await saveDirtySections();
                if (!isSaved || getHasUnsavedChanges()) {
                    Toast.Add.error(t("card.unsavedChanges.Keep editing"));
                    return;
                }
            }

            setIsWikiEditing(false);
        } finally {
            setIsSaving(false);
        }
    }, [getHasUnsavedChanges, isSaving, saveDirtySections, setIsWikiEditing]);

    const handleCancelEditing = useCallback(() => {
        cancelDirtySections();
        setIsWikiEditing(false);
    }, [cancelDirtySections, setIsWikiEditing]);

    return (
        <Box className="flex max-h-[calc(100vh_-_theme(spacing.40))] flex-col overflow-hidden rounded-xl border bg-card/70 shadow-sm">
            {/* Modern Top Document Action Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/25 px-4 py-2.5">
                <WikiPrivateOption wiki={wiki} changeTab={changeTab} />
                <Flex items="center" justify="end" gap="1.5" className="flex-wrap">
                    <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => navigate(ROUTES.BOARD.WIKI_ACTIVITY(project.uid, wiki.uid))}
                    >
                        {t("board.Activity")}
                    </Button>
                    <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => navigate(ROUTES.BOARD.WIKI_METADATA(project.uid, wiki.uid))}
                    >
                        {t("metadata.Metadata")}
                    </Button>
                    {linkedCardUID ? (
                        <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => navigate(ROUTES.BOARD.CARD(project.uid, linkedCardUID))}
                        >
                            {t("wiki.View on board")}
                        </Button>
                    ) : (
                        canCreateLinkedCard && (
                            <Button
                                size="sm"
                                variant="secondary"
                                disabled={isCreatingLinkedCard}
                                onClick={async () => {
                                    const promise = createLinkedCard({ project_uid: project.uid, wiki_uid: wiki.uid });
                                    Toast.Add.promise(promise, {
                                        loading: t("common.Creating..."),
                                        error: (error) => {
                                            const messageRef = { message: "" };
                                            const { handle } = setupApiErrorHandler({}, messageRef);
                                            handle(error);
                                            return messageRef.message;
                                        },
                                        success: ({ created }) =>
                                            created ? t("wiki.Linked card created") : t("wiki.Linked card already exists"),
                                    });
                                    try {
                                        const { card } = await promise;
                                        wiki.linked_card_uid = card.uid;
                                        navigate(ROUTES.BOARD.CARD(project.uid, card.uid));
                                    } catch {
                                        // The toast above owns the error presentation.
                                    }
                                }}
                            >
                                {t("wiki.Show on board")}
                            </Button>
                        )
                    )}
                    {canStartEditing && (
                        <>
                            {!isWikiEditing ? (
                                <>
                                    <Button
                                        size="sm"
                                        variant="secondary"
                                        disabled={redactBusy}
                                        title={t("settings.interfaceText.Mask secrets help")}
                                        onClick={() => void handleRedactHistory()}
                                    >
                                        <ShieldCheckIcon className="mr-1 h-3.5 w-3.5" />
                                        {t("wiki.secrets.redactHistory", { defaultValue: "이력 정리" })}
                                    </Button>
                                    <Button size="sm" variant="default" onClick={enterEditMode}>
                                        {t("common.Edit")}
                                    </Button>
                                </>
                            ) : (
                                <>
                                    <div className="relative">
                                        <Button
                                            size="sm"
                                            variant="secondary"
                                            type="button"
                                            onMouseDown={(e) => e.preventDefault()}
                                            onClick={() => void openInsertSecretPicker()}
                                        >
                                            <KeyRoundIcon className="mr-1 h-3.5 w-3.5" />
                                            {t("wiki.secrets.insertSecret", { defaultValue: "시크릿 삽입" })}
                                        </Button>
                                        {insertSecretOpen && (
                                            <div className="absolute right-0 top-full z-50 mt-1.5 w-72 rounded-lg border bg-popover p-2 text-popover-foreground shadow-lg">
                                                <div className="mb-1.5 flex items-center justify-between px-1">
                                                    <span className="text-xs font-semibold">
                                                        {t("wiki.secrets.pickToInsert", { defaultValue: "삽입할 시크릿 선택" })}
                                                    </span>
                                                    <button
                                                        type="button"
                                                        className="text-[11px] text-muted-foreground hover:text-foreground"
                                                        onClick={() => setInsertSecretOpen(false)}
                                                    >
                                                        {t("common.Close", { defaultValue: "닫기" })}
                                                    </button>
                                                </div>
                                                {boardSecretsLoading ? (
                                                    <p className="px-2 py-3 text-xs text-muted-foreground">
                                                        {t("common.Loading...", { defaultValue: "불러오는 중..." })}
                                                    </p>
                                                ) : boardSecrets.length === 0 ? (
                                                    <p className="px-2 py-3 text-xs text-muted-foreground">
                                                        {t("wiki.secrets.noneToInsert", {
                                                            defaultValue: "등록된 활성 시크릿이 없습니다. 시크릿 탭에서 먼저 등록하세요.",
                                                        })}
                                                    </p>
                                                ) : (
                                                    <ul className="max-h-56 space-y-1 overflow-y-auto">
                                                        {boardSecrets.map((item) => (
                                                            <li key={item.uri}>
                                                                <button
                                                                    type="button"
                                                                    onMouseDown={(e) => e.preventDefault()}
                                                                    onClick={() => handleInsertSecret(item)}
                                                                    className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-xs hover:bg-accent"
                                                                >
                                                                    <LockIcon className="h-3 w-3 shrink-0 text-primary" />
                                                                    <span className="truncate font-mono font-medium">{item.name}</span>
                                                                </button>
                                                            </li>
                                                        ))}
                                                    </ul>
                                                )}
                                            </div>
                                        )}
                                    </div>
                                    <Button size="sm" variant="secondary" onClick={handleCancelEditing}>
                                        {t("common.Cancel")}
                                    </Button>
                                    <Button size="sm" variant="default" disabled={isSaving} onClick={handleSaveEditing}>
                                        {t("common.Save")}
                                    </Button>
                                </>
                            )}
                        </>
                    )}
                </Flex>
            </div>

            {/* Scrollable Document Canvas */}
            <div className="flex-1 overflow-y-auto px-4 pb-16 pt-4 sm:px-8 md:pb-8">
                <div className="mx-auto w-full max-w-4xl">
                    <WikiTitle wiki={wiki} />
                    <Box
                        ref={viewerContentRef}
                        onPointerDown={handleStartEditing}
                        position="relative"
                        data-wiki-content
                        className={cn(
                            "mt-2",
                            canStartEditing && !isEditing && "cursor-text rounded-lg transition-colors hover:bg-accent/15"
                        )}
                    >
                        {!isEditing && canStartEditing && viewerSelection && (
                            <div
                                ref={viewerSecretBarRef}
                                data-testid="wiki-viewer-secret-toolbar"
                                style={{ top: `${viewerSelection.top}px`, left: `${viewerSelection.left}px` }}
                                className="fixed z-50 -translate-x-1/2 flex items-center gap-1.5 rounded-lg border bg-popover px-2.5 py-1.5 text-popover-foreground shadow-lg"
                                onMouseDown={(e) => {
                                    if (!viewerSecretPromptOpen) e.preventDefault();
                                }}
                            >
                                {!viewerSecretPromptOpen ? (
                                    <button
                                        type="button"
                                        disabled={secretPending}
                                        onClick={() => setViewerSecretPromptOpen(true)}
                                        className="inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-2 py-1 text-xs font-medium hover:bg-accent hover:text-accent-foreground disabled:opacity-50"
                                    >
                                        <LockIcon className="h-3.5 w-3.5 text-primary" />
                                        {t("wiki.secretSelection.convert")}
                                    </button>
                                ) : (
                                    <form
                                        className="flex items-center gap-1.5"
                                        onSubmit={(e) => {
                                            e.preventDefault();
                                            if (viewerSecretName.trim()) {
                                                void convertViewerSecretSelection(viewerSecretName, viewerSelection.selection);
                                            }
                                        }}
                                    >
                                        <input
                                            type="text"
                                            autoFocus
                                            value={viewerSecretName}
                                            onChange={(e) => setViewerSecretName(e.target.value)}
                                            onKeyDown={(e) => {
                                                if (e.key === "Escape") {
                                                    setViewerSecretPromptOpen(false);
                                                    setViewerSecretName("");
                                                }
                                            }}
                                            placeholder={t("wiki.secretSelection.name")}
                                            className="h-7 w-44 rounded border bg-background px-2 text-xs text-foreground outline-none focus:border-primary"
                                        />
                                        <Button
                                            type="submit"
                                            size="sm"
                                            variant="default"
                                            disabled={secretPending || !viewerSecretName.trim()}
                                            className="h-7 px-2 text-xs"
                                        >
                                            {t("common.Save")}
                                        </Button>
                                        <Button
                                            type="button"
                                            size="sm"
                                            variant="secondary"
                                            disabled={secretPending}
                                            onClick={() => {
                                                setViewerSecretPromptOpen(false);
                                                setViewerSecretName("");
                                                setViewerSelection(null);
                                            }}
                                            className="h-7 px-2 text-xs"
                                        >
                                            {t("common.Cancel")}
                                        </Button>
                                    </form>
                                )}
                            </div>
                        )}
                        <PlateEditor
                            key={`${wiki.uid}:${generation}:${secretReload}`}
                            wikiSecretSelection={{
                                selectionChanged,
                                disabled: !isEditing || isSaving || secretPending,
                                isSupported: (editor) => {
                                    if (!editor.selection) return false;
                                    const text = editor.api.string(editor.selection);
                                    return text.trim().length > 0 && !/[\n\r]/.test(text) && !text.includes("secret://");
                                },
                                convert: convertSecretSelection,
                            }}
                            value={content}
                            currentUser={currentUser}
                            mentionables={mentionables}
                            linkables={wikis}
                            className={cn(
                                "min-h-[24rem] px-2 py-3",
                                isEditing && "rounded-lg border bg-background/60 px-4 py-4"
                            )}
                            readOnly={!isEditing}
                            editorType={EEditorType.WikiContent}
                            form={{
                                project_uid: project.uid,
                                wiki_uid: wiki.uid,
                                editor_generation: generation,
                            }}
                            placeholder={!isEditing ? t("wiki.No content") : undefined}
                            setValue={() => {}}
                            onEditorChange={handleEditorChange}
                            serializeOnChange={false}
                            editorRef={editorRef}
                            focusOnReady={isEditing}
                        />
                    </Box>
                </div>
            </div>
        </Box>
    );
});

export default WikiContent;
