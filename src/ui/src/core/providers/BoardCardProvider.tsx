import { getCardDraftStore } from "@/core/stores/CardDraftStore";
import { NativeImageCommentProvider } from "@/components/ImagePreviewDialog/NativeImageCommentProvider";
import { flipDraftKey, useCardFlipDraftStore } from "@/pages/BoardPage/components/card/CardFlipDraftStore";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { AuthUser, Project, ProjectCard, User } from "@/core/models";
import useRoleActionFilter from "@/core/hooks/useRoleActionFilter";
import { ISocketContext, useSocket } from "@/core/providers/SocketProvider";
import { TUserLikeModel } from "@/core/models/ModelRegistry";
import { ProjectRole } from "@/core/models/roles";
import type { ICardCommentAnchor } from "@/core/models/types/card-comment-anchor.type";

// Reserve body and comment panel space inside the actual card.
const COMMENT_PANEL_MIN_SURFACE_WIDTH = 760;

export interface IBoardCardContext {
    projectUID: string;
    boardProject?: Project.TModel;
    boardMemberSnapshot?: User.TModel[];
    card: ProjectCard.TModel;
    currentUser: AuthUser.TModel;
    viewportRef: React.RefObject<HTMLDivElement | null>;
    hasRoleAction: ReturnType<typeof useRoleActionFilter<ProjectRole.TActions>>["hasRoleAction"];
    canEditCard: bool;
    socket: ISocketContext;
    replyRef: React.RefObject<(target: TUserLikeModel) => void>;
    anchoredCommentRef: React.RefObject<(anchor: ICardCommentAnchor) => void>;
    cardEditMode: "view" | "edit";
    isCardEditing: bool;
    setCardEditMode: React.Dispatch<React.SetStateAction<"view" | "edit">>;
    enterCardEditMode: () => void;
    leaveCardEditMode: (session?: object) => void;
    getCardEditSession: () => object;
    toggleCardEditMode: () => void;
    sharedClassNames: {
        popoverContent: string;
    };
}

interface IBoardCardProviderProps {
    projectUID: string;
    boardProject?: Project.TModel;
    boardMemberSnapshot?: User.TModel[];
    card: ProjectCard.TModel;
    currentUser: AuthUser.TModel;
    viewportRef: React.RefObject<HTMLDivElement | null>;
    children: React.ReactNode;
}

const initialContext = {
    projectUID: "",
    boardProject: undefined,
    boardMemberSnapshot: [],
    card: {} as ProjectCard.TModel,
    currentUser: {} as AuthUser.TModel,
    viewportRef: { current: null },
    hasRoleAction: () => false,
    canEditCard: false,
    socket: {} as ISocketContext,
    replyRef: { current: () => {} },
    anchoredCommentRef: { current: () => {} },
    cardEditMode: "view" as const,
    isCardEditing: false,
    setCardEditMode: () => "view",
    enterCardEditMode: () => {},
    leaveCardEditMode: () => {},
    getCardEditSession: () => ({}),
    toggleCardEditMode: () => {},
    sharedClassNames: {} as IBoardCardContext["sharedClassNames"],
};

const BoardCardContext = createContext<IBoardCardContext>(initialContext);

export interface IBoardCardPanelContext {
    isCommentPanelOpen: bool;
    setIsCommentPanelOpen: React.Dispatch<React.SetStateAction<bool>>;
    toggleCommentPanel: () => void;
    isActionPanelOpen: bool;
    setIsActionPanelOpen: React.Dispatch<React.SetStateAction<bool>>;
    toggleActionPanel: () => void;
    commentLayoutMode: "mobile" | "panel";
    commentSurfaceRef: React.RefObject<HTMLDivElement | null>;
}

const initialPanelContext = {
    isCommentPanelOpen: false,
    setIsCommentPanelOpen: () => false,
    toggleCommentPanel: () => {},
    isActionPanelOpen: false,
    setIsActionPanelOpen: () => false,
    toggleActionPanel: () => {},
    commentLayoutMode: "mobile" as const,
    commentSurfaceRef: { current: null },
};

const BoardCardPanelContext = createContext<IBoardCardPanelContext>(initialPanelContext);

export const BoardCardProvider = ({
    projectUID,
    boardProject,
    boardMemberSnapshot,
    card,
    currentUser,
    viewportRef,
    children,
}: IBoardCardProviderProps): React.ReactNode => {
    const socket = useSocket();
    const replyRef = useRef<(target: TUserLikeModel) => void>(() => {});
    const anchoredCommentRef = useRef<(anchor: ICardCommentAnchor) => void>(() => {});
    const commentCount = card.useField("count_comment");
    const [isCommentPanelOpen, setIsCommentPanelOpen] = useState(() => commentCount > 0);
    const [isActionPanelOpen, setIsActionPanelOpen] = useState(false);
    const commentSurfaceRef = useRef<HTMLDivElement | null>(null);
    const [commentLayoutMode, setCommentLayoutMode] = useState<"mobile" | "panel">("mobile");
    const [cardEditMode, updateCardEditMode] = useState<"view" | "edit">(() =>
        useCardFlipDraftStore.getState().drafts[flipDraftKey(currentUser.uid, projectUID, card.uid)] ? "edit" : "view"
    );
    const editSessionRef = useRef<object>({});
    const cardEditModeRef = useRef(cardEditMode);
    const setCardEditMode = useCallback<React.Dispatch<React.SetStateAction<"view" | "edit">>>((value) => {
        const next = typeof value === "function" ? value(cardEditModeRef.current) : value;
        if (next !== cardEditModeRef.current) {
            editSessionRef.current = {};
            cardEditModeRef.current = next;
        }
        updateCardEditMode(next);
    }, []);
    const getCardEditSession = useCallback(() => editSessionRef.current, []);
    useEffect(
        () => () => {
            editSessionRef.current = {};
        },
        [currentUser.uid, projectUID, card.uid]
    );
    const currentUserRoleActions = card.useField("current_auth_role_actions");
    const { hasRoleAction } = useRoleActionFilter(currentUserRoleActions);
    const canEditCard = hasRoleAction(ProjectRole.EAction.CardUpdate);
    const sharedClassNames = useMemo(
        () => ({
            popoverContent: "w-full max-w-[calc(var(--radix-popper-available-width)_-_theme(spacing.10))]",
        }),
        []
    );

    useEffect(() => {
        const surface = commentSurfaceRef.current;
        if (!surface) return;
        const updateLayoutMode = () =>
            setCommentLayoutMode(surface.clientWidth >= COMMENT_PANEL_MIN_SURFACE_WIDTH + (isActionPanelOpen ? 172 : 0) ? "panel" : "mobile");
        const observer = new ResizeObserver(updateLayoutMode);
        observer.observe(surface);
        updateLayoutMode();
        return () => observer.disconnect();
    }, [isActionPanelOpen, currentUser.uid, projectUID, card.uid]);

    const toggleCommentPanel = useCallback(() => setIsCommentPanelOpen((prev) => !prev), []);
    const toggleActionPanel = useCallback(() => setIsActionPanelOpen((prev) => !prev), []);
    const enterCardEditMode = useCallback(() => {
        if (!canEditCard) {
            return;
        }

        setCardEditMode("edit");
    }, [canEditCard]);
    const leaveCardEditMode = useCallback(
        (session?: object) => {
            if (session && session !== editSessionRef.current) return;
            useCardFlipDraftStore.getState().clear(flipDraftKey(currentUser.uid, projectUID, card.uid));
            getCardDraftStore().clearDraft({ userUID: currentUser.uid, projectUID, kind: "card-edit", scopeUID: card.uid });
            setCardEditMode("view");
        },
        [currentUser.uid, projectUID, card.uid]
    );
    const toggleCardEditMode = useCallback(() => {
        if (!canEditCard) {
            return;
        }

        setCardEditMode((prev) => (prev === "edit" ? "view" : "edit"));
    }, [canEditCard]);

    const contextValue = useMemo(
        () => ({
            projectUID,
            boardProject,
            boardMemberSnapshot,
            card,
            currentUser,
            viewportRef,
            hasRoleAction,
            canEditCard,
            socket,
            replyRef,
            anchoredCommentRef,
            cardEditMode,
            isCardEditing: cardEditMode === "edit",
            setCardEditMode,
            enterCardEditMode,
            leaveCardEditMode,
            getCardEditSession,
            toggleCardEditMode,
            sharedClassNames,
        }),
        [
            projectUID,
            boardProject,
            boardMemberSnapshot,
            card,
            currentUser,
            viewportRef,
            hasRoleAction,
            canEditCard,
            socket,
            cardEditMode,
            enterCardEditMode,
            leaveCardEditMode,
            getCardEditSession,
            toggleCardEditMode,
            sharedClassNames,
        ]
    );
    const panelContextValue = useMemo(
        () => ({
            isCommentPanelOpen,
            setIsCommentPanelOpen,
            toggleCommentPanel,
            isActionPanelOpen,
            setIsActionPanelOpen,
            toggleActionPanel,
            commentLayoutMode,
            commentSurfaceRef,
        }),
        [isCommentPanelOpen, toggleCommentPanel, isActionPanelOpen, toggleActionPanel, commentLayoutMode]
    );

    return (
        <BoardCardContext.Provider value={contextValue}>
            <BoardCardPanelContext.Provider value={panelContextValue}>
                <NativeImageCommentProvider
                    key={`${currentUser.uid}-${projectUID}-${card.uid}`}
                    cardUID={card.uid}
                    anchoredCommentRef={anchoredCommentRef}
                    surfaceRef={commentSurfaceRef}
                    openComments={() => setIsCommentPanelOpen(true)}
                >
                    {children}
                </NativeImageCommentProvider>
            </BoardCardPanelContext.Provider>
        </BoardCardContext.Provider>
    );
};

export const useBoardCard = () => {
    const context = useContext(BoardCardContext);
    if (!context) {
        throw new Error("useBoardCard must be used within a BoardCardProvider");
    }
    return context;
};

export const useBoardCardPanel = () => {
    const context = useContext(BoardCardPanelContext);
    if (!context) {
        throw new Error("useBoardCardPanel must be used within a BoardCardProvider");
    }
    return context;
};
