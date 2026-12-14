import { useEffect, useMemo, useRef, useState } from "react";
import { draggable } from "@atlaskit/pragmatic-drag-and-drop/element/adapter";
import Button from "@/components/base/Button";
import IconComponent from "@/components/base/IconComponent";
import Input from "@/components/base/Input";
import Textarea from "@/components/base/Textarea";
import type { CatalogApp } from "@/controllers/api/board/useBoardAppCatalog";
import { APP_CARD_DRAG_TYPE } from "../board/AppCardDropData";
import AppPanelWorkflowGate from "./AppPanelWorkflowGate";

interface NativePanelPreset {
    id: string;
    badge: string;
    title: string;
    description: string;
}

const OFFICIAL_PRESETS: Record<string, NativePanelPreset[]> = {
    github: [
        {
            id: "gh-pr",
            badge: "PR · 코드 리뷰",
            title: "[GitHub] PR 리뷰 및 머지 체크",
            description: "```a2ui\n[{\"version\":\"1.0\",\"createSurface\":{\"surfaceId\":\"gh-pr-card\",\"catalogId\":\"https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json\",\"components\":[{\"id\":\"root\",\"component\":\"Card\",\"child\":\"col\"},{\"id\":\"col\",\"component\":\"Column\",\"children\":[\"t\",\"d\"]},{\"id\":\"t\",\"component\":\"Text\",\"text\":\"**GitHub PR 연동 앱카드**\",\"variant\":\"body\"},{\"id\":\"d\",\"component\":\"Text\",\"text\":\"체크 실행 결과와 워크플로우 단계가 자동으로 동기화됩니다.\",\"variant\":\"caption\"}]}}]\n```",
        },
        {
            id: "gh-issue",
            badge: "Issue · 작업",
            title: "[GitHub] 이슈 대응 작업",
            description: "GitHub 이슈와 연결된 앱카드입니다. 보드에서 단계 이동 시 워크플로우 자동화가 연동됩니다.",
        },
    ],
    glitchtip: [
        {
            id: "gt-error",
            badge: "Error · 장애 대응",
            title: "[GlitchTip] 런타임 오류 조사 및 수정",
            description: "```a2ui\n[{\"version\":\"1.0\",\"createSurface\":{\"surfaceId\":\"gt-err-card\",\"catalogId\":\"https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json\",\"components\":[{\"id\":\"root\",\"component\":\"Card\",\"child\":\"col\"},{\"id\":\"col\",\"component\":\"Column\",\"children\":[\"t\",\"d\"]},{\"id\":\"t\",\"component\":\"Text\",\"text\":\"**GlitchTip 오류 대응 앱카드**\",\"variant\":\"body\"},{\"id\":\"d\",\"component\":\"Text\",\"text\":\"이슈 해결 상태(`resolved`)가 관측되면 워크플로우가 자동 갱신됩니다.\",\"variant\":\"caption\"}]}}]\n```",
        },
    ],
    dokploy: [
        {
            id: "dk-deploy",
            badge: "Deploy · 배포",
            title: "[Dokploy] 서비스 배포 및 헬스체크",
            description: "```a2ui\n[{\"version\":\"1.0\",\"createSurface\":{\"surfaceId\":\"dk-dep-card\",\"catalogId\":\"https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json\",\"components\":[{\"id\":\"root\",\"component\":\"Card\",\"child\":\"col\"},{\"id\":\"col\",\"component\":\"Column\",\"children\":[\"t\",\"d\"]},{\"id\":\"t\",\"component\":\"Text\",\"text\":\"**Dokploy 배포 추적 앱카드**\",\"variant\":\"body\"},{\"id\":\"d\",\"component\":\"Text\",\"text\":\"배포 성공/실패 시그널이 카드 근거로 자동 기록됩니다.\",\"variant\":\"caption\"}]}}]\n```",
        },
    ],
};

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
            className={`group cursor-grab rounded-xl border border-border/80 bg-card p-3 shadow-sm transition hover:border-primary/60 hover:shadow active:cursor-grabbing ${
                dragging ? "opacity-50 ring-2 ring-primary" : ""
            }`}
        >
            <div className="flex items-center justify-between gap-2">
                <span className="rounded-md bg-primary/10 px-1.5 py-0.5 text-[11px] font-medium text-primary">{badge}</span>
                <span className="flex items-center gap-1 text-[11px] text-muted-foreground">
                    <IconComponent icon="grip-vertical" className="size-3.5" aria-hidden="true" />
                    보드로 드래그
                </span>
            </div>
            <p className="mt-1.5 text-sm font-medium leading-snug text-foreground">{title}</p>
        </div>
    );
}

export default function NativeAppPanel({
    app,
    projectUID,
    onClose,
}: {
    app: CatalogApp;
    projectUID: string;
    onClose: () => void;
}) {
    const [customTitle, setCustomTitle] = useState(`[${app.panel?.name ?? app.name}] `);
    const [customDescription, setCustomDescription] = useState("");
    const canUsePanelCardsEndpoint = Boolean(app.binding && app.capabilities.includes("cards.create"));
    const presets = useMemo(
        () =>
            OFFICIAL_PRESETS[app.key] ?? [
                {
                    id: `${app.key}-default`,
                    badge: app.panel?.name ?? app.name,
                    title: `[${app.panel?.name ?? app.name}] 새 앱카드`,
                    description: `${app.name} 네이티브 패널에서 생성된 앱카드입니다.`,
                },
            ],
        [app.key, app.name, app.panel?.name]
    );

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
                    <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-medium text-primary">네이티브 패널</span>
                </div>
                <Button size="icon" variant="ghost" onClick={onClose} aria-label="패널 닫기">
                    ×
                </Button>
            </div>
            <AppPanelWorkflowGate projectUID={projectUID} appKey={app.key} hasRequirements={Boolean(app.workflow_requirements)} />
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-3">
                <div className="rounded-xl border border-border/60 bg-muted/20 p-3 text-xs leading-relaxed text-muted-foreground">
                    아래 카드를 <strong className="text-foreground">원하는 보드 컬럼으로 드래그&드롭</strong>하면 즉시 앱카드가 생성됩니다.
                </div>

                <div className="space-y-2">
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">빠른 앱카드 (드래그&드롭)</h3>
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
                    <h3 className="text-xs font-semibold uppercase tracking-wider text-muted-foreground">직접 입력 후 드래그</h3>
                    <Input
                        value={customTitle}
                        onChange={(e) => setCustomTitle(e.target.value)}
                        placeholder="앱카드 제목 입력..."
                        aria-label="앱카드 제목"
                    />
                    <Textarea
                        value={customDescription}
                        onChange={(e) => setCustomDescription(e.target.value)}
                        placeholder="설명 또는 A2UI 블록 (선택)"
                        rows={3}
                        aria-label="앱카드 설명"
                    />
                    {customTitle.trim() && (
                        <DraggableAppCardTile
                            projectUID={projectUID}
                            app={app}
                            badge="드래그해서 보드에 놓기"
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
