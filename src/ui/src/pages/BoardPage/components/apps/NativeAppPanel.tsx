import { useEffect, useRef, useState } from "react";
import { draggable } from "@atlaskit/pragmatic-drag-and-drop/element/adapter";
import { cn } from "@/core/utils/ComponentUtils";
import Button from "@/components/base/Button";
import IconComponent from "@/components/base/IconComponent";
import Input from "@/components/base/Input";
import Textarea from "@/components/base/Textarea";
import type { CatalogApp } from "@/controllers/api/board/useBoardAppCatalog";
import { APP_CARD_DRAG_TYPE } from "../board/AppCardDropData";
import AppPanelWorkflowGate from "./AppPanelWorkflowGate";

import { useTranslation } from "react-i18next";
import { panelPresets } from "./nativePanelPresets";

function DraggableAppCardTile({
    projectUID,
    app,
    title,
    description,
    badge,
    canUsePanelCardsEndpoint,
}: {
    projectUID: string;
    app: CatalogApp;
    title: string;
    description: string;
    badge: string;
    canUsePanelCardsEndpoint: boolean;
}) {
    const [t] = useTranslation();
    const ref = useRef<HTMLDivElement>(null);
    const [dragging, setDragging] = useState(false);

    useEffect(() => {
        const el = ref.current;
        if (!el || !title.trim()) return;
        return draggable({
            element: el,
            getInitialData: () => ({
                type: APP_CARD_DRAG_TYPE,
                projectUID,
                appKey: app.key,
                appName: app.panel?.name ?? app.name,
                title: title.trim(),
                description,
                canUsePanelCardsEndpoint,
            }),
            onDragStart: () => setDragging(true),
            onDrop: () => setDragging(false),
        });
    }, [app.key, app.name, app.panel?.name, canUsePanelCardsEndpoint, description, projectUID, title]);

    return (
        <div
            ref={ref}
            data-native-app-draggable="true"
            className={cn(
                "group cursor-grab rounded-xl border border-border/80 bg-card p-3 shadow-sm transition",
                "hover:border-primary/60 hover:shadow active:cursor-grabbing",
                dragging && "opacity-50 ring-2 ring-primary"
            )}
        >
            <div className="flex items-center justify-between gap-2">
                <span className="rounded-md bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary">{badge}</span>
                <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
                    <IconComponent icon="grip-vertical" className="size-3.5" aria-hidden="true" />
                    {t("project.nativePanel.Drag to board")}
                </span>
            </div>
            <p className="mt-1.5 text-sm font-medium leading-snug text-foreground">{title}</p>
        </div>
    );
}

export default function NativeAppPanel({ app, projectUID, onClose }: { app: CatalogApp; projectUID: string; onClose: () => void }) {
    const [customTitle, setCustomTitle] = useState(`[${app.panel?.name ?? app.name}] `);
    const [customDescription, setCustomDescription] = useState("");
    const canUsePanelCardsEndpoint = Boolean(app.binding && app.capabilities.includes("cards.create"));
    const [t] = useTranslation();
    const presets = panelPresets(app, t);
    return (
        <div
            className="flex h-full min-h-0 flex-col bg-background"
            role="region"
            data-app-panel-mode="native"
            aria-label={app.panel?.name ?? app.name}
        >
            <div className="flex items-center justify-between gap-2 border-b px-3 py-2">
                <div className="flex min-w-0 items-center gap-2">
                    <span className="truncate text-sm font-semibold">{app.panel?.name ?? app.name}</span>
                    <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-medium text-primary">
                        {t("project.nativePanel.Native panel")}
                    </span>
                </div>
                <Button size="icon" variant="ghost" onClick={onClose} aria-label={t("project.Close App panel")}>
                    ×
                </Button>
            </div>
            <AppPanelWorkflowGate projectUID={projectUID} appKey={app.key} hasRequirements={Boolean(app.workflow_requirements)} />
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3">
                <div className="rounded-xl border border-border/60 bg-muted/20 p-3 text-xs leading-relaxed text-muted-foreground">
                    {t("project.nativePanel.Drop instructions")}
                </div>

                <div className="space-y-2">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{t("project.nativePanel.Quick cards")}</h3>
                    <div className="space-y-2">
                        {presets.map((preset) => (
                            <DraggableAppCardTile
                                key={preset.id}
                                projectUID={projectUID}
                                app={app}
                                badge={preset.badge}
                                title={preset.title}
                                description={preset.description}
                                canUsePanelCardsEndpoint={canUsePanelCardsEndpoint}
                            />
                        ))}
                    </div>
                </div>

                <div className="space-y-2 border-t border-border/60 pt-3">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">{t("project.nativePanel.Custom card")}</h3>
                    <Input
                        value={customTitle}
                        onChange={(e) => setCustomTitle(e.target.value)}
                        placeholder={t("project.nativePanel.Title placeholder")}
                        aria-label={t("project.nativePanel.Title label")}
                    />
                    <Textarea
                        value={customDescription}
                        onChange={(e) => setCustomDescription(e.target.value)}
                        placeholder={t("project.nativePanel.Description placeholder")}
                        rows={3}
                        aria-label={t("project.nativePanel.Description label")}
                    />
                    {customTitle.trim() && (
                        <DraggableAppCardTile
                            projectUID={projectUID}
                            app={app}
                            badge={t("project.nativePanel.Drag to board")}
                            title={customTitle}
                            description={customDescription}
                            canUsePanelCardsEndpoint={canUsePanelCardsEndpoint}
                        />
                    )}
                </div>
            </div>
        </div>
    );
}
