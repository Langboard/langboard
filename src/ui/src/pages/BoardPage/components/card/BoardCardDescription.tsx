import { flipDraftKey, useCardFlipDraftStore } from "./CardFlipDraftStore";
import Box from "@/components/base/Box";
import Button from "@/components/base/Button";
import IconComponent from "@/components/base/IconComponent";
import Skeleton from "@/components/base/Skeleton";
import Toast from "@/components/base/Toast";
import type { TEditor } from "@/components/Editor/editor-kit";
import { PlateEditor } from "@/components/Editor/lazy-plate-editor";
import { sanitizeEditorContent } from "@/components/Editor/utils";
import { BotModel, ProjectCard, ProjectCardComment } from "@/core/models";
import { ProjectRole } from "@/core/models/roles";
import { useBoardCard, useBoardCardPanel } from "@/core/providers/BoardCardProvider";
import { getCardDraftStore, type IDraftScope } from "@/core/stores/CardDraftStore";
import { cn } from "@/core/utils/ComponentUtils";
import { useBoardCardSectionSaveActions } from "@/pages/BoardPage/components/card/BoardCardSectionSaveProvider";
import useGetCardComments from "@/controllers/api/card/comment/useGetCardComments";
import { EEditorType } from "@langboard/core/constants";
import { AIChatPlugin, AIPlugin } from "@platejs/ai/react";
import { memo, type PointerEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { VirtualizedDescriptionContent } from "@/pages/BoardPage/components/card/description/VirtualizedDescriptionContent";
import { buildDescriptionChunks, type IDescriptionChunk } from "@/pages/BoardPage/components/card/description/descriptionChunks";
import { areAnchorMarkersEqual, type IAnchorMarkerPosition } from "@/pages/BoardPage/components/card/anchorMarkers";
import {
    captureCardCommentAnchor,
    normalizeAnchorPreview,
    resolveCardCommentAnchorElement,
    type ICardCommentAnchor,
} from "@/pages/BoardPage/components/card/comment/commentAnchor";
import CardContentBlockList from "@/pages/BoardPage/components/card/CardContentBlockList";
import { BoardCardDescriptionStaticChunk } from "./description/BoardCardDescriptionStaticChunk";

interface IAnchorComposerPosition {
    anchor: ICardCommentAnchor;
    left: number;
    top: number;
}

interface IAnchorCommentSnapshot {
    anchor: ICardCommentAnchor | null;
    content: string;
}

interface IAnchorCommentSubscriptionProps {
    comment: ProjectCardComment.TModel;
    onChange: (commentUID: string, snapshot: IAnchorCommentSnapshot | null) => void;
}

function AnchorCommentSubscription({ comment, onChange }: IAnchorCommentSubscriptionProps) {
    const anchor = comment.useField("anchor") ?? null;
    const content = comment.useField("content")?.content ?? "";

    useEffect(() => {
        onChange(comment.uid, { anchor: anchor?.type === "ImageRegionSelector" ? null : anchor, content });
    }, [anchor, comment.uid, content, onChange]);

    useEffect(() => () => onChange(comment.uid, null), [comment.uid, onChange]);

    return null;
}

interface IBoardCardDescriptionProps {
    scrollParentRef: React.RefObject<HTMLDivElement | null>;
}

export function SkeletonBoardCardDescription() {
    return (
        <Box>
            <Box h="full" className="min-h-[calc(theme(spacing.56)_-_theme(spacing.8))] text-muted-foreground">
                <Skeleton w="full" className="h-[calc(theme(spacing.56)_-_theme(spacing.8))]" />
            </Box>
        </Box>
    );
}

const BoardCardDescription = memo(({ scrollParentRef }: IBoardCardDescriptionProps): React.JSX.Element => {
    const { projectUID, card, currentUser, hasRoleAction, isCardEditing, anchoredCommentRef } = useBoardCard();
    const { setIsCommentPanelOpen, commentSurfaceRef } = useBoardCardPanel();
    const [t] = useTranslation();
    const editorRef = useRef<TEditor>(null);
    const descriptionRef = useRef<HTMLDivElement>(null);
    const updateCollaborativeDescriptionRef = useRef<((value: string) => void) | null>(null);
    const resetCollaborativeDescriptionRef = useRef<((value: string) => void) | null>(null);
    const projectMembers = card.useForeignFieldArray("project_members");
    const visibility = card.useField("visibility");
    const bots = BotModel.Model.useModels(() => true);
    const mentionables = useMemo(() => (visibility === "PRIVATE" ? [] : [...projectMembers, ...bots]), [visibility, projectMembers, bots]);
    const cards = ProjectCard.Model.useModels((model) => model.uid !== card.uid && model.project_uid === projectUID, [projectUID, card]);
    const modelComments = ProjectCardComment.Model.useModels((model) => model.card_uid === card.uid, [card]);
    const { data: commentsData } = useGetCardComments({ project_uid: projectUID, card_uid: card.uid });
    const comments = commentsData?.comments ?? modelComments;
    const description = card.useField("description");
    const restoredDraft = useCardFlipDraftStore.getState().drafts[flipDraftKey(currentUser.uid, projectUID, card.uid)];
    const cardEditDraftScope = useMemo<IDraftScope>(
        () => ({ userUID: currentUser.uid, projectUID, kind: "card-edit", scopeUID: card.uid }),
        [currentUser.uid, projectUID, card.uid]
    );
    const originalContentRef = useRef("");
    originalContentRef.current = sanitizeEditorContent(description?.content ?? "");
    const draftSaveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const pendingDraftRef = useRef<{ scope: IDraftScope; editor: TEditor; original: string } | null>(null);
    const currentUserUIDRef = useRef(currentUser.uid);
    currentUserUIDRef.current = currentUser.uid;

    const flushDescriptionDraft = useCallback(() => {
        const pending = pendingDraftRef.current;
        pendingDraftRef.current = null;
        if (draftSaveTimerRef.current) {
            clearTimeout(draftSaveTimerRef.current);
            draftSaveTimerRef.current = null;
        }
        if (!pending) {
            return;
        }
        // Fence against account changes since the edit was captured.
        if (currentUserUIDRef.current !== pending.scope.userUID) {
            return;
        }
        const content = sanitizeEditorContent(pending.editor.api.markdown.serialize());
        if (content === pending.original) {
            getCardDraftStore().clearDraft(pending.scope);
            return;
        }
        getCardDraftStore().saveDraft(pending.scope, content);
    }, []);

    const cancelDescriptionDraft = useCallback(() => {
        pendingDraftRef.current = null;
        if (draftSaveTimerRef.current) {
            clearTimeout(draftSaveTimerRef.current);
            draftSaveTimerRef.current = null;
        }
        getCardDraftStore().clearDraft(cardEditDraftScope);
    }, [cardEditDraftScope]);

    const handleEditorChangeForDraft = useCallback(
        (changedEditor: TEditor) => {
            const scope = { ...cardEditDraftScope };
            // Fenced at flush time by userUID; capture against the scope's own user.
            if (currentUserUIDRef.current !== scope.userUID) {
                return;
            }
            pendingDraftRef.current = { scope, editor: changedEditor, original: originalContentRef.current };
            if (draftSaveTimerRef.current) {
                clearTimeout(draftSaveTimerRef.current);
            }
            draftSaveTimerRef.current = setTimeout(flushDescriptionDraft, 600);
        },
        [cardEditDraftScope, flushDescriptionDraft]
    );

    useEffect(() => {
        const onPageHide = () => flushDescriptionDraft();
        window.addEventListener("pagehide", onPageHide);
        return () => {
            window.removeEventListener("pagehide", onPageHide);
            flushDescriptionDraft();
        };
        // Flush logic reads refs only; the effect must be mounted once.
    }, []);
    const contentBlocks = card.useField("content_blocks") ?? [];
    const [isEditing, setIsEditing] = useState(false);
    // Seed the editor from the localStorage draft when one exists for this card;
    // it survives refresh/tab close and is at least as fresh as the flip snapshot.
    const cardEditDraftContent = useMemo(() => {
        if (!isEditing) {
            return null;
        }
        return getCardDraftStore().getDraft(cardEditDraftScope)?.content ?? null;
        // Seed is intentionally evaluated once per edit session.
    }, [isEditing, cardEditDraftScope]);
    const [anchorComposer, setAnchorComposer] = useState<IAnchorComposerPosition | null>(null);
    const [anchorMarkers, setAnchorMarkers] = useState<IAnchorMarkerPosition[]>([]);
    const [anchorCommentSnapshots, setAnchorCommentSnapshots] = useState<Record<string, IAnchorCommentSnapshot>>({});
    const pointerDownPositionRef = useRef<{ x: number; y: number } | null>(null);
    const { registerSectionCancelHandler, registerSectionSaveHandler } = useBoardCardSectionSaveActions();
    const canEdit = hasRoleAction(ProjectRole.EAction.CardUpdate);
    const canStartEditing = canEdit && isCardEditing;
    useEffect(() => {
        if (canStartEditing) {
            setIsEditing(true);
        }
    }, [canStartEditing]);
    const updateAnchorCommentSnapshot = useCallback((commentUID: string, snapshot: IAnchorCommentSnapshot | null) => {
        setAnchorCommentSnapshots((current) => {
            if (!snapshot) {
                if (!(commentUID in current)) {
                    return current;
                }
                const next = { ...current };
                delete next[commentUID];
                return next;
            }
            const previous = current[commentUID];
            if (previous?.anchor === snapshot.anchor && previous.content === snapshot.content) {
                return current;
            }
            return { ...current, [commentUID]: snapshot };
        });
    }, []);
    const stopEditing = useCallback(() => {
        if (!editorRef.current) {
            return;
        }

        const aiTransforms = editorRef.current.getTransforms(AIPlugin);
        const aiChatApi = editorRef.current.getApi(AIChatPlugin);
        aiChatApi.aiChat?.stop?.();
        aiTransforms.ai?.undo?.();
        aiChatApi.aiChat?.hide?.();
    }, []);

    const chunks = useMemo(
        () => (contentBlocks.length ? [] : buildDescriptionChunks(description?.content ?? "")),
        [description?.content, contentBlocks.length]
    );
    const renderRichTextChunk = useCallback(
        (chunk: IDescriptionChunk) => (
            <BoardCardDescriptionStaticChunk
                key={chunk.id}
                chunk={chunk}
                currentUser={currentUser}
                mentionables={mentionables}
                cards={cards}
                projectUID={projectUID}
                cardUID={card.uid}
            />
        ),
        [currentUser, mentionables, cards, projectUID, card.uid]
    );
    const handleCollaborativeValueReady = useCallback((updateValue: ((value: string) => void) | null) => {
        updateCollaborativeDescriptionRef.current = updateValue;
    }, []);

    const handleCollaborativeValueResetReady = useCallback((resetValue: ((value: string) => void) | null) => {
        resetCollaborativeDescriptionRef.current = resetValue;
    }, []);

    const handleSave = useCallback(() => {
        if (isEditing && !updateCollaborativeDescriptionRef.current) {
            const original = sanitizeEditorContent(description?.content ?? "");
            const retained = getCardDraftStore().getDraft(cardEditDraftScope)?.content ?? restoredDraft?.description?.content ?? original;
            const current = sanitizeEditorContent(editorRef.current?.api.markdown.serialize() ?? original);
            // Editing another section also mounts this editor. An untouched
            // description needs no collaboration write; retain every real draft.
            if (!pendingDraftRef.current && current === original && sanitizeEditorContent(retained) === original) {
                return null;
            }
            throw new Error("Description collaboration is not ready");
        }

        // Persist any debounce-pending edit before serializing, so a failed
        // submit still leaves the latest content recoverable.
        flushDescriptionDraft();

        const nextContent = sanitizeEditorContent(editorRef.current?.api.markdown.serialize() ?? description?.content ?? "");
        const originalContent = sanitizeEditorContent(description?.content ?? "");

        if (nextContent === originalContent) {
            resetCollaborativeDescriptionRef.current?.(description?.content ?? "");
            cancelDescriptionDraft();
            setIsEditing(false);
            return null;
        }

        return {
            description: {
                ...(description ?? {}),
                content: nextContent,
            },
        };
    }, [description, isEditing, flushDescriptionDraft, cancelDescriptionDraft, cardEditDraftScope, restoredDraft]);

    const handleCancel = useCallback(() => {
        resetCollaborativeDescriptionRef.current?.(description?.content ?? "");
        stopEditing();
        cancelDescriptionDraft();
        setIsEditing(false);
    }, [description, stopEditing, cancelDescriptionDraft]);

    useEffect(() => {
        if (!isCardEditing && isEditing) {
            stopEditing();
            setIsEditing(false);
        }
    }, [isCardEditing, isEditing, stopEditing]);

    const handleCopyDescription = async () => {
        try {
            await navigator.clipboard.writeText(description?.content ?? "");
            Toast.Add.success(t("common.Copied."));
        } catch {
            Toast.Add.error(t("editor.errors.upload.unknown"));
        }
    };

    const handlePointerDown = useCallback(
        (e: PointerEvent<HTMLDivElement>) => {
            if (!canStartEditing || isEditing) {
                return;
            }

            pointerDownPositionRef.current = {
                x: e.clientX,
                y: e.clientY,
            };
        },
        [canStartEditing, isEditing]
    );

    const captureSelection = useCallback(() => {
        if (isEditing) {
            setAnchorComposer(null);
            return;
        }
        const root = descriptionRef.current;
        const selection = window.getSelection();
        const anchor = root ? captureCardCommentAnchor(root, selection) : null;
        if (!root || !anchor || !selection?.rangeCount) {
            setAnchorComposer(null);
            return;
        }
        const rangeRect = selection.getRangeAt(0).getBoundingClientRect();
        const rootRect = root.getBoundingClientRect();
        setAnchorComposer({
            anchor,
            left: Math.max(8, Math.min(rangeRect.left - rootRect.left, rootRect.width - 112)),
            top: Math.max(0, rangeRect.bottom - rootRect.top + 6),
        });
    }, [isEditing]);

    const handlePointerUp = useCallback(
        (e: PointerEvent<HTMLDivElement>) => {
            captureSelection();
            if ((e.target as HTMLElement).closest("button")) {
                pointerDownPositionRef.current = null;
                return;
            }
            const pointerDownPosition = pointerDownPositionRef.current;
            pointerDownPositionRef.current = null;
            if (!canStartEditing || isEditing || !pointerDownPosition) {
                return;
            }

            const movedDistance = Math.hypot(e.clientX - pointerDownPosition.x, e.clientY - pointerDownPosition.y);
            if (movedDistance > 4 || window.getSelection()?.toString()) {
                return;
            }

            requestAnimationFrame(() => {
                setIsEditing(true);
            });
        },
        [canStartEditing, captureSelection, isEditing]
    );

    useEffect(() => {
        const root = descriptionRef.current;
        if (!root || isEditing) {
            setAnchorMarkers([]);
            return;
        }

        const updateMarkers = () => {
            const rootRect = root.getBoundingClientRect();
            const seen = new Map<number, number>();
            const next = comments.flatMap((comment) => {
                const snapshot = anchorCommentSnapshots[comment.uid];
                const anchor = snapshot?.anchor;
                if (!anchor) {
                    return [];
                }
                const block = resolveCardCommentAnchorElement(root, anchor);
                if (!block) {
                    return [];
                }
                const blockTop = block.getBoundingClientRect().top - rootRect.top;
                const roundedTop = Math.round(blockTop);
                const stackIndex = seen.get(roundedTop) ?? 0;
                seen.set(roundedTop, stackIndex + 1);
                return [
                    {
                        commentUID: comment.uid,
                        quote: anchor.exact,
                        commentPreview: normalizeAnchorPreview(snapshot.content),
                        top: blockTop + stackIndex * 24,
                    },
                ];
            });
            setAnchorMarkers((previous) => (areAnchorMarkersEqual(previous, next) ? previous : next));
        };

        updateMarkers();
        const observer = new ResizeObserver(updateMarkers);
        observer.observe(root);
        return () => observer.disconnect();
    }, [anchorCommentSnapshots, comments, description?.content, isEditing, chunks.length]);

    const openAnchoredComment = useCallback(
        (commentUID: string) => {
            setIsCommentPanelOpen(true);
            window.setTimeout(() => {
                commentSurfaceRef.current?.querySelector<HTMLElement>(`[data-card-comment-uid="${CSS.escape(commentUID)}"]`)?.scrollIntoView({
                    behavior: "smooth",
                    block: "center",
                });
            }, 100);
        },
        [setIsCommentPanelOpen, commentSurfaceRef]
    );

    const readDraftDescription = useCallback(
        () => sanitizeEditorContent(editorRef.current?.api.markdown.serialize() ?? description?.content ?? ""),
        [description]
    );
    useEffect(
        () => registerSectionSaveHandler("description", handleSave, readDraftDescription),
        [handleSave, registerSectionSaveHandler, readDraftDescription]
    );
    useEffect(() => registerSectionCancelHandler("description", handleCancel), [handleCancel, registerSectionCancelHandler]);

    return (
        <Box>
            {!isEditing && (
                <Box className="mb-2 flex justify-end">
                    <Button
                        variant="ghost"
                        size="sm"
                        className="h-7 gap-1 text-muted-foreground"
                        disabled={!description?.content}
                        onClick={handleCopyDescription}
                    >
                        <IconComponent icon="copy" size="3.5" />
                        {t("common.Copy")}
                    </Button>
                </Box>
            )}
            {isEditing && (
                <Box
                    data-card-description-hint
                    className="mb-2 flex items-center gap-1.5 rounded-md border border-border/60 bg-muted/40 px-2.5 py-1.5 text-xs text-muted-foreground"
                >
                    <IconComponent icon="message-square" size="3.5" className="shrink-0" />
                    <span>{t("card.descriptionProgressHint")}</span>
                </Box>
            )}
            <Box
                ref={descriptionRef}
                data-card-description
                className={cn("relative", canStartEditing && !isEditing && "cursor-text rounded-md transition-colors hover:bg-accent/20")}
                onPointerDown={handlePointerDown}
                onPointerUp={handlePointerUp}
            >
                {comments.map((comment) => (
                    <AnchorCommentSubscription key={comment.uid} comment={comment} onChange={updateAnchorCommentSnapshot} />
                ))}
                {anchorComposer && (
                    <Button
                        size="sm"
                        className="absolute z-30 h-8 gap-1 rounded-full shadow-lg"
                        style={{ left: anchorComposer.left, top: anchorComposer.top }}
                        onPointerDown={(event) => {
                            event.preventDefault();
                            event.stopPropagation();
                        }}
                        onClick={() => {
                            anchoredCommentRef.current(anchorComposer.anchor);
                            setAnchorComposer(null);
                            window.getSelection()?.removeAllRanges();
                        }}
                    >
                        <IconComponent icon="message-square" size="4" />
                        {t("card.Comment on selection")}
                    </Button>
                )}
                {anchorMarkers.map((marker) => (
                    <button
                        key={marker.commentUID}
                        type="button"
                        className={cn(
                            "group absolute right-1 z-20 flex size-5 items-center justify-center rounded-full border border-brand/40",
                            "bg-brand/15 text-brand transition-colors hover:bg-brand/20"
                        )}
                        style={{ top: marker.top }}
                        title={marker.quote}
                        aria-label={t("card.Open anchored comment")}
                        onPointerDown={(event) => event.stopPropagation()}
                        onClick={() => openAnchoredComment(marker.commentUID)}
                    >
                        <IconComponent icon="message-square" size="3" />
                        <span
                            className={cn(
                                "pointer-events-none absolute right-6 top-1/2 hidden w-64 -translate-y-1/2 rounded-lg border",
                                "bg-popover p-2 text-left text-popover-foreground shadow-xl group-hover:block group-focus-visible:block"
                            )}
                        >
                            <span className="block truncate text-[11px] font-medium text-brand">“{marker.quote}”</span>
                            <span className="mt-1 line-clamp-3 block text-xs leading-5 text-muted-foreground">
                                {marker.commentPreview || t("card.Open anchored comment")}
                            </span>
                        </span>
                    </button>
                ))}
                {!isEditing && contentBlocks.length ? (
                    <CardContentBlockList
                        blocks={contentBlocks}
                        renderRichText={(text) => buildDescriptionChunks(text).map(renderRichTextChunk)}
                        renderRichTextChunk={renderRichTextChunk}
                        renderVirtualized={(blockChunks, renderChunk) => (
                            <VirtualizedDescriptionContent
                                chunks={blockChunks}
                                currentUser={currentUser}
                                mentionables={mentionables}
                                cards={cards}
                                projectUID={projectUID}
                                cardUID={card.uid}
                                scrollParentRef={scrollParentRef}
                                renderChunk={renderChunk}
                            />
                        )}
                    />
                ) : isEditing ? (
                    <PlateEditor
                        value={
                            cardEditDraftContent !== null
                                ? { ...(restoredDraft?.description ?? description ?? {}), content: cardEditDraftContent }
                                : (restoredDraft?.description ?? description)
                        }
                        mentionables={mentionables}
                        linkables={cards}
                        currentUser={currentUser}
                        containerClassName="overflow-y-visible"
                        className="h-full min-h-[calc(theme(spacing.56)_-_theme(spacing.8))] px-6 py-3"
                        readOnly={false}
                        editorType={EEditorType.CardDescription}
                        form={{
                            project_uid: projectUID,
                            card_uid: card.uid,
                        }}
                        placeholder={t("card.No description")}
                        setValue={() => {}}
                        authoritativeCollaborativeValue={cardEditDraftContent ?? restoredDraft?.description?.content ?? description?.content ?? ""}
                        onCollaborativeValueReady={handleCollaborativeValueReady}
                        onCollaborativeValueResetReady={handleCollaborativeValueResetReady}
                        serializeOnChange={false}
                        onEditorChange={handleEditorChangeForDraft}
                        focusOnReady
                        focusOnReadyEdge="startEditor"
                        editorRef={editorRef}
                    />
                ) : (
                    <VirtualizedDescriptionContent
                        chunks={chunks}
                        currentUser={currentUser}
                        mentionables={mentionables}
                        cards={cards}
                        projectUID={projectUID}
                        cardUID={card.uid}
                        scrollParentRef={scrollParentRef}
                    />
                )}
            </Box>
        </Box>
    );
});

export default BoardCardDescription;
