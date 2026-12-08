import { useState, type DragEvent, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ProjectColumn } from "@/core/models";
import { useBoard } from "@/core/providers/BoardProvider";
import useAuthStore from "@/core/stores/AuthStore";
import useBoardAppCatalog from "@/controllers/api/board/useBoardAppCatalog";
import { api } from "@/core/helpers/Api";
import Toast from "@/components/base/Toast";
import { createApiErrorMessageHandler } from "@/core/helpers/setupApiErrorHandler";
import { BOARD_CARD_FOCUS_EVENT, type IBoardCardFocusEventDetail } from "./BoardConstants";

export const LANGBOARD_APP_CARD_DRAG_MIME = "application/x-langboard-app-card";

interface AppCardDragPayload {
    app_key: string;
    title: string;
    description?: string;
}

function parseAppCardPayload(raw: string): AppCardDragPayload | null {
    try {
        const parsed = JSON.parse(raw) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
        const record = parsed as Record<string, unknown>;
        if (typeof record.app_key !== "string" || !record.app_key.trim()) return null;
        if (typeof record.title !== "string" || !record.title.trim()) return null;
        return {
            app_key: record.app_key.trim(),
            title: record.title.trim().slice(0, 300),
            description: typeof record.description === "string" ? record.description.slice(0, 65536) : "",
        };
    } catch {
        return null;
    }
}

export default function AppCardDrop({ column, children }: { column: ProjectColumn.TModel; children: ReactNode }) {
    const [t] = useTranslation();
    const { canDragCards } = useBoard();
    const isArchive = column.useField("is_archive");
    const actor = useAuthStore((state) => state.currentUser?.uid);
    const catalog = useBoardAppCatalog(column.project_uid, actor, !!actor && canDragCards && !isArchive);
    const [over, setOver] = useState(false);
    const [pending, setPending] = useState(false);

    const hasAppCardData = (event: DragEvent) =>
        canDragCards && !isArchive && !!actor && Array.from(event.dataTransfer.types).includes(LANGBOARD_APP_CARD_DRAG_MIME);

    const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
        if (!hasAppCardData(event)) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
        if (!over) setOver(true);
    };

    const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        setOver(false);
    };

    const handleDrop = (event: DragEvent<HTMLDivElement>) => {
        setOver(false);
        if (!hasAppCardData(event) || pending) return;
        const payload = parseAppCardPayload(event.dataTransfer.getData(LANGBOARD_APP_CARD_DRAG_MIME));
        if (!payload) return;
        event.preventDefault();
        event.stopPropagation();

        const matchedApp = catalog.data?.find(
            (app) => app.key === payload.app_key && app.is_available !== false && app.binding?.state === "enabled"
        );
        if (!matchedApp || !matchedApp.app_revision || !matchedApp.binding?.revision) {
            Toast.Add.error(t("common.Action unavailable"));
            return;
        }

        setPending(true);
        const promise = api
            .post<{ card: { uid: string; project_column_uid: string; title: string; owner_app_key: string }; created: boolean }>(
                `/board/${column.project_uid}/apps/${encodeURIComponent(matchedApp.key)}/panel/cards`,
                {
                    app_revision: matchedApp.app_revision,
                    binding_revision: matchedApp.binding.revision,
                    column_uid: column.uid,
                    title: payload.title,
                    description: payload.description ?? "",
                },
                { env: { interceptToast: true } as never }
            )
            .then((res) => res.data);

        Toast.Add.promise(promise, {
            loading: t("common.Creating..."),
            error: createApiErrorMessageHandler(),
            success: `${matchedApp.name} 카드가 생성되었습니다.`,
        });

        void promise
            .then(({ card }) => {
                requestAnimationFrame(() =>
                    requestAnimationFrame(() => {
                        document.dispatchEvent(
                            new CustomEvent<IBoardCardFocusEventDetail>(BOARD_CARD_FOCUS_EVENT, {
                                detail: { cardUID: card.uid, columnUID: card.project_column_uid, focus: true },
                            })
                        );
                    })
                );
            })
            .catch(() => {})
            .finally(() => setPending(false));
    };

    return (
        <div
            data-app-card-column={column.uid}
            aria-busy={pending}
            onDragOver={handleDragOver}
            onDragLeave={handleDragLeave}
            onDrop={handleDrop}
            className={over ? "flex shrink-0 rounded-2xl ring-2 ring-primary transition-shadow" : "flex shrink-0"}
        >
            {children}
        </div>
    );
}
