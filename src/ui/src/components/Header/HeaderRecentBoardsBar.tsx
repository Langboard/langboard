import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation } from "react-router";
import { useTranslation } from "react-i18next";
import IconComponent from "@/components/base/IconComponent";
import Popover from "@/components/base/Popover";
import useGetProjects from "@/controllers/api/dashboard/useGetProjects";
import { usePageNavigateRef } from "@/core/hooks/usePageNavigate";
import { Project } from "@/core/models";
import { useAuth } from "@/core/providers/AuthProvider";
import { ROUTES } from "@/core/routing/constants";
import { cn } from "@/core/utils/ComponentUtils";
import ProjectAvatar from "@/pages/DashboardPage/components/ProjectAvatar";
import {
    clearRecentBoards,
    recordBoardVisit,
    removeRecentBoard,
    seedRecentBoards,
    useRecentBoards,
} from "@/components/Header/RecentBoardsStore";

type TVisitTab = "recent" | "favorites";

const BOARD_PATH_REGEX = /^\/board\/([^/]+)/;

function extractBoardUID(pathname: string): string | null {
    const match = BOARD_PATH_REGEX.exec(pathname);
    return match?.[1] ?? null;
}

const HeaderRecentBoardsBar = memo(() => {
    const [t] = useTranslation();
    const { currentUser } = useAuth();
    const userUID = currentUser?.uid ?? "";
    const location = useLocation();
    const navigate = usePageNavigateRef();
    const currentBoardUID = useMemo(() => extractBoardUID(location.pathname), [location.pathname]);

    const { data } = useGetProjects({ enabled: Boolean(userUID), refetchOnWindowFocus: false });
    const projects = data?.projects;
    const recentState = useRecentBoards(userUID);

    const [open, setOpen] = useState(false);
    const [tab, setTab] = useState<TVisitTab>("recent");
    const stripRef = useRef<HTMLDivElement>(null);
    const [canScrollLeft, setCanScrollLeft] = useState(false);
    const [canScrollRight, setCanScrollRight] = useState(false);

    const projectMap = useMemo(() => {
        const map = new Map<string, Project.TModel>();
        for (const project of projects ?? []) {
            map.set(project.uid, project);
        }
        return map;
    }, [projects]);

    // Seed once from server-side last_viewed_at if the user has no saved local history yet.
    useEffect(() => {
        if (!userUID || recentState.initialized || !projects?.length) return;
        const viewedTime = (value: Date | string | null | undefined) => {
            if (!value) return 0;
            const ms = value instanceof Date ? value.getTime() : new Date(value).getTime();
            return Number.isFinite(ms) ? ms : 0;
        };
        const seeded = [...projects]
            .filter((project) => viewedTime(project.last_viewed_at) > 0)
            .sort((a, b) => viewedTime(b.last_viewed_at) - viewedTime(a.last_viewed_at))
            .slice(0, 12)
            .map((project) => project.uid);
        if (currentBoardUID && projectMap.has(currentBoardUID)) {
            seedRecentBoards(userUID, [currentBoardUID, ...seeded.filter((uid) => uid !== currentBoardUID)]);
        } else if (seeded.length > 0) {
            seedRecentBoards(userUID, seeded);
        }
    }, [userUID, recentState.initialized, projects, currentBoardUID, projectMap]);

    // Record visit whenever navigating to an accessible board.
    useEffect(() => {
        if (!userUID || !currentBoardUID) return;
        if (projects && !projectMap.has(currentBoardUID)) return;
        recordBoardVisit(userUID, currentBoardUID);
    }, [userUID, currentBoardUID, projects, projectMap]);

    const recentProjects = useMemo(
        () =>
            recentState.uids
                .map((uid) => projectMap.get(uid))
                .filter((project): project is Project.TModel => Boolean(project)),
        [recentState.uids, projectMap]
    );

    const favoriteProjects = useMemo(
        () => (projects ?? []).filter((project) => project.starred),
        [projects]
    );

    const stripProjects = tab === "recent" ? recentProjects : favoriteProjects;

    const updateScrollButtons = useCallback(() => {
        const el = stripRef.current;
        if (!el) return;
        setCanScrollLeft(el.scrollLeft > 2);
        setCanScrollRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 2);
    }, []);

    useEffect(() => {
        updateScrollButtons();
        const el = stripRef.current;
        if (!el || typeof ResizeObserver === "undefined") return;
        const observer = new ResizeObserver(updateScrollButtons);
        observer.observe(el);
        return () => observer.disconnect();
    }, [stripProjects.length, tab, updateScrollButtons]);

    const scrollStrip = (direction: -1 | 1) => {
        const el = stripRef.current;
        if (!el) return;
        el.scrollBy({ left: direction * 200, behavior: "smooth" });
    };

    const handleOpenBoard = (uid: string) => {
        setOpen(false);
        navigate(ROUTES.BOARD.MAIN(uid));
    };

    if (!userUID) return null;

    return (
        <div
            data-header-visit-bar=""
            className="hidden min-w-0 flex-1 items-center gap-1 md:flex"
            aria-label={t("dashboard.Recent visits")}
        >
            <div className="mx-1 h-4 w-px shrink-0 bg-border/70" aria-hidden="true" />
            <Popover.Root open={open} onOpenChange={setOpen}>
                <Popover.Trigger asChild>
                    <button
                        type="button"
                        data-visit-bar-trigger=""
                        aria-expanded={open}
                        className={cn(
                            "inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border border-border/60 bg-muted/40 px-2 text-xs font-medium text-foreground/90 transition-colors hover:bg-muted",
                            open && "border-primary/40 bg-muted text-foreground"
                        )}
                    >
                        <IconComponent
                            icon={tab === "recent" ? "clock" : "star"}
                            size="3"
                            className={cn("shrink-0", tab === "favorites" ? "text-amber-400" : "text-muted-foreground")}
                        />
                        <span>{tab === "recent" ? t("dashboard.Recent visits") : t("dashboard.Favorites")}</span>
                        <IconComponent
                            icon={open ? "chevron-up" : "chevron-down"}
                            size="3"
                            className="shrink-0 text-muted-foreground"
                        />
                    </button>
                </Popover.Trigger>

                <button
                    type="button"
                    aria-label={t("dashboard.Scroll left")}
                    disabled={!canScrollLeft}
                    onClick={() => scrollStrip(-1)}
                    className="hidden size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-25 lg:inline-flex"
                >
                    <IconComponent icon="chevron-left" size="3.5" />
                </button>

                <div
                    ref={stripRef}
                    onScroll={updateScrollButtons}
                    className="hidden min-w-0 flex-1 items-center gap-1 overflow-x-auto [scrollbar-width:none] lg:flex [&::-webkit-scrollbar]:hidden"
                >
                    {stripProjects.length === 0 ? (
                        <span className="truncate px-1.5 text-xs text-muted-foreground/70">
                            {tab === "recent" ? t("dashboard.No recent boards") : t("dashboard.No favorite boards")}
                        </span>
                    ) : (
                        stripProjects.map((project) => {
                            const isCurrent = project.uid === currentBoardUID;
                            return (
                                <div
                                    key={project.uid}
                                    className={cn(
                                        "group/visit-chip inline-flex h-7 max-w-[168px] shrink-0 items-center gap-1 rounded-md px-1.5 text-xs transition-colors",
                                        isCurrent
                                            ? "bg-primary/15 text-primary ring-1 ring-inset ring-primary/30"
                                            : "text-muted-foreground hover:bg-muted/80 hover:text-foreground"
                                    )}
                                >
                                    <button
                                        type="button"
                                        onClick={() => handleOpenBoard(project.uid)}
                                        className="flex min-w-0 items-center gap-1.5 text-left focus:outline-none"
                                        title={project.title}
                                    >
                                        <ProjectAvatar project={project} className="size-4 shrink-0 rounded-[4px] text-[9px]" />
                                        <span className="truncate font-medium">{project.title}</span>
                                    </button>
                                    {tab === "recent" && (
                                        <button
                                            type="button"
                                            aria-label={t("dashboard.Remove {{title}} from recent visits", { title: project.title })}
                                            onClick={(event) => {
                                                event.stopPropagation();
                                                removeRecentBoard(userUID, project.uid);
                                            }}
                                            className="inline-flex size-4 shrink-0 items-center justify-center rounded text-muted-foreground/60 transition-colors hover:bg-foreground/10 hover:text-foreground"
                                        >
                                            <IconComponent icon="x" size="3" />
                                        </button>
                                    )}
                                </div>
                            );
                        })
                    )}
                </div>

                <button
                    type="button"
                    aria-label={t("dashboard.Scroll right")}
                    disabled={!canScrollRight}
                    onClick={() => scrollStrip(1)}
                    className="hidden size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:pointer-events-none disabled:opacity-25 lg:inline-flex"
                >
                    <IconComponent icon="chevron-right" size="3.5" />
                </button>

                <button
                    type="button"
                    data-visit-bar-all=""
                    onClick={() => setOpen((prev) => !prev)}
                    className="hidden h-7 shrink-0 items-center rounded-md px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground lg:inline-flex"
                >
                    {t("dashboard.All")}
                </button>

                <Popover.Content
                    align="start"
                    sideOffset={8}
                    data-workbench-context=""
                    className="w-[500px] max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border bg-popover p-0 shadow-xl"
                >
                    <div role="tablist" className="grid grid-cols-2 border-b bg-muted/20">
                        <button
                            type="button"
                            role="tab"
                            aria-selected={tab === "recent"}
                            onClick={() => setTab("recent")}
                            className={cn(
                                "flex items-center justify-center gap-1.5 border-b-2 py-2.5 text-xs font-semibold transition-colors",
                                tab === "recent"
                                    ? "border-primary bg-background/70 text-foreground"
                                    : "border-transparent text-muted-foreground hover:text-foreground"
                            )}
                        >
                            <IconComponent icon="clock" size="3.5" />
                            <span>{t("dashboard.Recent visits")}</span>
                            <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                                {recentProjects.length}
                            </span>
                        </button>
                        <button
                            type="button"
                            role="tab"
                            aria-selected={tab === "favorites"}
                            onClick={() => setTab("favorites")}
                            className={cn(
                                "flex items-center justify-center gap-1.5 border-b-2 py-2.5 text-xs font-semibold transition-colors",
                                tab === "favorites"
                                    ? "border-primary bg-background/70 text-foreground"
                                    : "border-transparent text-muted-foreground hover:text-foreground"
                            )}
                        >
                            <IconComponent icon="star" size="3.5" className={tab === "favorites" ? "text-amber-400" : undefined} />
                            <span>{t("dashboard.Favorites")}</span>
                            <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                                {favoriteProjects.length}
                            </span>
                        </button>
                    </div>

                    <div className="max-h-[280px] overflow-y-auto p-3">
                        {tab === "recent" ? (
                            recentProjects.length === 0 ? (
                                <div className="flex flex-col items-center justify-center gap-1.5 py-8 text-center text-xs text-muted-foreground">
                                    <IconComponent icon="clock" size="5" className="opacity-40" />
                                    <p>{t("dashboard.No recent boards")}</p>
                                </div>
                            ) : (
                                <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                                    {recentProjects.map((project) => {
                                        const isCurrent = project.uid === currentBoardUID;
                                        return (
                                            <div
                                                key={project.uid}
                                                className={cn(
                                                    "group/grid-item flex min-w-0 items-center gap-1 rounded-lg px-2 py-1.5 text-xs transition-colors",
                                                    isCurrent
                                                        ? "bg-primary/15 text-primary ring-1 ring-inset ring-primary/30"
                                                        : "text-foreground/90 hover:bg-muted/80"
                                                )}
                                            >
                                                <button
                                                    type="button"
                                                    onClick={() => handleOpenBoard(project.uid)}
                                                    className="flex min-w-0 flex-1 items-center gap-1.5 text-left focus:outline-none"
                                                    title={project.title}
                                                >
                                                    <ProjectAvatar project={project} className="size-4 shrink-0 rounded-[4px] text-[9px]" />
                                                    <span className="truncate font-medium">{project.title}</span>
                                                </button>
                                                <button
                                                    type="button"
                                                    aria-label={t("dashboard.Remove {{title}} from recent visits", { title: project.title })}
                                                    onClick={(event) => {
                                                        event.stopPropagation();
                                                        removeRecentBoard(userUID, project.uid);
                                                    }}
                                                    className="inline-flex size-4 shrink-0 items-center justify-center rounded text-muted-foreground/60 transition-colors hover:bg-foreground/10 hover:text-foreground"
                                                >
                                                    <IconComponent icon="x" size="3" />
                                                </button>
                                            </div>
                                        );
                                    })}
                                </div>
                            )
                        ) : favoriteProjects.length === 0 ? (
                            <div className="flex flex-col items-center justify-center gap-1.5 py-8 text-center text-xs text-muted-foreground">
                                <IconComponent icon="star" size="5" className="opacity-40" />
                                <p>{t("dashboard.No favorite boards")}</p>
                            </div>
                        ) : (
                            <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                                {favoriteProjects.map((project) => {
                                    const isCurrent = project.uid === currentBoardUID;
                                    return (
                                        <button
                                            key={project.uid}
                                            type="button"
                                            onClick={() => handleOpenBoard(project.uid)}
                                            title={project.title}
                                            className={cn(
                                                "flex min-w-0 items-center gap-1.5 rounded-lg px-2 py-1.5 text-left text-xs transition-colors",
                                                isCurrent
                                                    ? "bg-primary/15 text-primary ring-1 ring-inset ring-primary/30"
                                                    : "text-foreground/90 hover:bg-muted/80"
                                            )}
                                        >
                                            <ProjectAvatar project={project} className="size-4 shrink-0 rounded-[4px] text-[9px]" />
                                            <span className="min-w-0 flex-1 truncate font-medium">{project.title}</span>
                                            <IconComponent icon="star" size="3" className="shrink-0 text-amber-400" />
                                        </button>
                                    );
                                })}
                            </div>
                        )}
                    </div>

                    <div className="flex items-center justify-between border-t bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
                        <span>
                            {tab === "recent"
                                ? t("dashboard.Recent boards count", { count: recentProjects.length })
                                : t("dashboard.Favorite boards count", { count: favoriteProjects.length })}
                        </span>
                        {tab === "recent" && (
                            <button
                                type="button"
                                disabled={recentProjects.length === 0}
                                onClick={() => clearRecentBoards(userUID)}
                                className="rounded px-1.5 py-0.5 font-medium text-muted-foreground transition-colors hover:bg-destructive/10 hover:text-destructive disabled:pointer-events-none disabled:opacity-40"
                            >
                                {t("dashboard.Clear all")}
                            </button>
                        )}
                    </div>
                </Popover.Content>
            </Popover.Root>
        </div>
    );
});

export default HeaderRecentBoardsBar;
