import useAuthStore from "@/core/stores/AuthStore";
import usePinnedAppRail from "@/core/apps/usePinnedAppRail";
import { lazy, memo, Suspense, useCallback, useEffect, useReducer, useState } from "react";
import { DashboardStyledLayout } from "@/components/Layout";
import { IActivityRailItem } from "@/components/Layout/ActivityRail";
import { ROUTES } from "@/core/routing/constants";
import { usePageNavigateRef } from "@/core/hooks/usePageNavigate";
import { Navigate } from "react-router";
import { DashboardProvider } from "@/core/providers/DashboardProvider";
import { useAuth } from "@/core/providers/AuthProvider";
import { useTranslation } from "react-i18next";
import { SkeletonProjectDiscoveryPage } from "@/pages/DashboardPage/components/ProjectDiscoveryPage";
import ProjectExplorerSidebar from "@/pages/DashboardPage/components/ProjectExplorerSidebar";
import { WORKBENCH_OPEN_MY_WORK_EVENT, WORKBENCH_TOGGLE_CONTEXT_EVENT } from "@/pages/DashboardPage/components/WorkbenchCommands";
import { useWorkbenchContextOpen } from "@/core/stores/UserSettingsStore";
import useResizeEvent from "@/core/hooks/useResizeEvent";
import { ScreenMap } from "@/core/utils/VariantUtils";

import { SkeletonCardsPage, SkeletonTrackingPage } from "./components/DashboardPageSkeletons";
import ProjectPage from "./ProjectPage";

// Load only the selected dashboard page; the shell and its loading states stay available.

const CardsPage = lazy(() => import("./CardsPage"));
const TrackingPage = lazy(() => import("./TrackingPage"));
const MyWorkPage = lazy(() => import("./MyWorkPage"));
const MyActivityPage = lazy(() => import("./MyActivityPage"));
const PersonalSignalInbox = lazy(() => import("./PersonalSignalInbox"));
const BoardMcpConnection = lazy(() => import("@/pages/BoardPage/components/mcp/BoardMcpConnection"));

const DashboardProxy = memo((): React.JSX.Element => {
    const [t] = useTranslation();
    const { currentUser } = useAuth();
    const identityVersion = useAuthStore((state) => state.getIdentityVersion());
    const sessionVersion = useAuthStore((state) => state.getSessionVersion());
    const actorScope = `${currentUser?.uid}:${identityVersion}:${sessionVersion}`;
    const [isExplorerOpen, setIsExplorerOpen] = useWorkbenchContextOpen(currentUser?.uid);
    const [isMobile, setIsMobile] = useState(window.innerWidth < ScreenMap.size.md);
    const [isMobileExplorerOpen, setIsMobileExplorerOpen] = useState(false);
    const [contextMode, setContextMode] = useState<"explorer" | "my-work" | "mcp">("explorer");
    const [isHomeExplorerOpen, setIsHomeExplorerOpen] = useState(false);
    const showContext = useCallback(
        (mode: "explorer" | "my-work" | "mcp") => {
            setContextMode(mode);
            if (isMobile) setIsMobileExplorerOpen(true);
            else {
                setIsHomeExplorerOpen(true);
                setIsExplorerOpen(true);
            }
        },
        [isMobile, setIsExplorerOpen]
    );
    useResizeEvent({ doneCallback: () => setIsMobile(window.innerWidth < ScreenMap.size.md) }, []);
    const toggleExplorer = useCallback(() => {
        if (isMobile) setIsMobileExplorerOpen((open) => !open);
        else {
            setIsHomeExplorerOpen((open) => !open);
            setIsExplorerOpen((open) => !open);
        }
    }, [isMobile, setIsExplorerOpen]);
    useEffect(() => {
        const toggle = toggleExplorer;
        const openMyWork = () => showContext("my-work");
        window.addEventListener(WORKBENCH_TOGGLE_CONTEXT_EVENT, toggle);
        window.addEventListener(WORKBENCH_OPEN_MY_WORK_EVENT, openMyWork);
        return () => {
            window.removeEventListener(WORKBENCH_TOGGLE_CONTEXT_EVENT, toggle);
            window.removeEventListener(WORKBENCH_OPEN_MY_WORK_EVENT, openMyWork);
        };
    }, [toggleExplorer, showContext]);
    const navigate = usePageNavigateRef();
    const pinnedApps = usePinnedAppRail({ userUID: currentUser?.uid });
    const [pageType, tabName] = location.pathname.split("/").slice(2);
    const scrollAreaUpdater = useReducer((x) => x + 1, 0);
    const [, updateStarredProjects] = useReducer((x) => x + 1, 0);
    const [scrollAreaMutable] = scrollAreaUpdater;

    let pageContent;
    let skeletonContent;
    switch (pageType) {
        case "cards":
            pageContent = <CardsPage />;
            skeletonContent = <SkeletonCardsPage />;
            break;
        case "tracking":
            pageContent = <TrackingPage />;
            skeletonContent = <SkeletonTrackingPage />;
            break;
        case "inbox":
            pageContent = <PersonalSignalInbox key={actorScope} actorScope={actorScope} />;
            skeletonContent = <SkeletonCardsPage />;
            break;
        case "my-work":
            pageContent = <MyWorkPage />;
            skeletonContent = <SkeletonCardsPage />;
            break;
        case "activity":
            pageContent = <MyActivityPage />;
            skeletonContent = <SkeletonCardsPage />;
            break;
        case "projects":
            switch (tabName) {
                case "all":
                case "starred":
                case "recent":
                case "unstarred":
                    pageContent = <ProjectPage updateStarredProjects={updateStarredProjects} scrollAreaUpdater={scrollAreaUpdater} />;
                    skeletonContent = <SkeletonProjectDiscoveryPage />;
                    break;
                default:
                    return <Navigate to={ROUTES.DASHBOARD.PROJECTS.ALL} />;
            }
            break;
        default:
            return <Navigate to={ROUTES.DASHBOARD.PROJECTS.ALL} />;
    }

    // Streamlined dashboard rail: Core (Projects, My Work, Inbox) | Apps zone | Settings.
    const isMyWorkSection = pageType === "my-work" || pageType === "cards" || pageType === "tracking" || pageType === "activity";
    const dashboardRailItems: IActivityRailItem[] = [
        {
            icon: "house",
            label: t("dashboard.Projects"),
            mobile: "primary",
            onClick: () => navigate(ROUTES.DASHBOARD.PROJECTS.ALL, { smooth: true }),
            active: pageType === "projects",
        },
        {
            icon: "list-checks",
            label: t("dashboard.My Work"),
            mobile: "primary",
            onClick: () => navigate(ROUTES.DASHBOARD.MY_WORK, { smooth: true }),
            active: isMyWorkSection,
        },
        {
            icon: "inbox",
            label: t("dashboard.personalInbox.title"),
            mobile: "primary",
            onClick: () => navigate(ROUTES.DASHBOARD.INBOX),
            active: pageType === "inbox",
        },
        ...pinnedApps.items,
        {
            icon: "store",
            label: t("settings.App store"),
            placement: "apps",
            mobile: "add",
            onClick: () => navigate(ROUTES.APPS.ROUTE),
        },
        {
            icon: "settings",
            label: t("settings.App settings"),
            onClick: () => navigate(ROUTES.SETTINGS.ROUTE, { smooth: true }),
            placement: "bottom",
        },
    ];

    const isDashboardContextHidden = isMobile || (pageType === "projects" ? !isHomeExplorerOpen : !isExplorerOpen);

    return (
        <DashboardStyledLayout
            headerNavs={[]}
            headerTitle={
                pageType === "inbox"
                    ? t("dashboard.personalInbox.title")
                    : isMyWorkSection
                      ? t("dashboard.My Work")
                      : t("dashboard.Projects")
            }
            activityRailItems={dashboardRailItems}
            workbenchContext={
                contextMode === "mcp" && currentUser?.uid ? (
                    <Suspense fallback={<SkeletonCardsPage />}>
                        <BoardMcpConnection userUID={currentUser.uid} />
                    </Suspense>
                ) : contextMode === "my-work" ? (
                    <div className="h-full overflow-y-auto">
                        <Suspense fallback={<SkeletonCardsPage />}>
                            <MyWorkPage compact onNavigate={() => isMobile && setIsMobileExplorerOpen(false)} />
                        </Suspense>
                    </div>
                ) : (
                    <ProjectExplorerSidebar
                        active={isMobile ? isMobileExplorerOpen : !isDashboardContextHidden}
                        onNavigate={() => isMobile && setIsMobileExplorerOpen(false)}
                    />
                )
            }
            workbenchContextHidden={isDashboardContextHidden}
            mobileWorkbenchContext={
                isMobile && isMobileExplorerOpen
                    ? {
                          title:
                              contextMode === "mcp"
                                  ? t("mcp.Langboard connection")
                                  : contextMode === "my-work"
                                    ? t("dashboard.My Work")
                                    : t("common.Explorer"),
                          icon: contextMode === "mcp" ? "plug" : contextMode === "my-work" ? "list-checks" : "panel-left",
                          onClose: () => setIsMobileExplorerOpen(false),
                      }
                    : undefined
            }
            scrollAreaMutable={scrollAreaMutable}
            className="overflow-x-hidden"
        >
            {currentUser ? (
                <DashboardProvider currentUser={currentUser}>
                    <Suspense fallback={skeletonContent}>{pageContent}</Suspense>
                </DashboardProvider>
            ) : (
                skeletonContent
            )}
        </DashboardStyledLayout>
    );
});

export default DashboardProxy;
