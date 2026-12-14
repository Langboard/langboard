import Box from "@/components/base/Box";
import Button from "@/components/base/Button";
import Flex from "@/components/base/Flex";
import IconComponent from "@/components/base/IconComponent";
import Skeleton from "@/components/base/Skeleton";
import Tabs from "@/components/base/Tabs";
import { api } from "@/core/helpers/Api";
import useGrabbingScrollHorizontal from "@/core/hooks/useGrabbingScrollHorizontal";
import { usePageLocation } from "@/core/hooks/usePageLocation";
import { usePageNavigateRef } from "@/core/hooks/usePageNavigate";
import { ProjectWiki } from "@/core/models";
import { useBoardWiki } from "@/core/providers/BoardWikiProvider";
import { ROUTES } from "@/core/routing/constants";
import { getEditorStore } from "@/core/stores/EditorStore";
import { cn } from "@/core/utils/ComponentUtils";
import WikiContent, { SkeletonWikiContent } from "@/pages/BoardPage/components/wiki/WikiContent";
import WikiCreateButton from "@/pages/BoardPage/components/wiki/WikiCreateButton";
import WikiEmptyState from "@/pages/BoardPage/components/wiki/WikiEmptyState";
import WikiSecretsPanel from "@/pages/BoardPage/components/wiki/WikiSecretsPanel";
import WikiTabList, { SkeletonWikiTabList } from "@/pages/BoardPage/components/wiki/WikiTabList";
import { BookOpenIcon, LockIcon } from "lucide-react";
import { memo, useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";

export function SkeletonWikiList() {
    return (
        <Box className="mx-auto flex w-full max-w-7xl flex-col gap-3 p-3 md:p-4">
            <Flex items="center" justify="between" gap="2">
                <SkeletonWikiTabList />
                <Flex h="full" gap="1">
                    <Skeleton size="8" />
                    <Skeleton size="8" />
                </Flex>
            </Flex>
            <SkeletonWikiContent />
        </Box>
    );
}

const WikiList = memo(() => {
    const wikiUID = usePageLocation().pathname.split("/")[4];
    const navigate = usePageNavigateRef();
    const { project, canAccessWiki, wikis } = useBoardWiki();

    // Auto-select: Redirect to first accessible wiki when no wikiUID and wikis exist
    useEffect(() => {
        if (!wikiUID && wikis.length > 0) {
            const sortedWikis = [...wikis].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
            const firstAccessibleWiki = sortedWikis.find((wiki) => canAccessWiki(false, wiki.uid));
            if (firstAccessibleWiki) {
                navigate(ROUTES.BOARD.WIKI_PAGE(project.uid, firstAccessibleWiki.uid));
                return;
            }
        }
    }, [wikiUID, wikis]);

    useEffect(() => {
        if (!canAccessWiki(true, wikiUID)) {
            getEditorStore().setCurrentEditor(null);
            navigate(ROUTES.BOARD.WIKI(project.uid));
        }
    }, [wikiUID]);

    return (
        <Tabs.Provider value={wikiUID}>
            <WikiListDisplay wikiUID={wikiUID} />
        </Tabs.Provider>
    );
});

interface IWikiListDisplayProps {
    wikiUID?: string;
}

type WikiSection = "docs" | "secrets";

function WikiListDisplay({ wikiUID }: IWikiListDisplayProps) {
    const navigate = usePageNavigateRef();
    const [t] = useTranslation();
    const { project, wikis, canAccessWiki, modeType, setModeType, wikiTabListId } = useBoardWiki();
    const { updateUI } = Tabs.useTabsContext();
    const { onPointerDown } = useGrabbingScrollHorizontal(wikiTabListId);
    const [activeSection, setActiveSection] = useState<WikiSection>("docs");
    const [secretCount, setSecretCount] = useState<number | null>(null);

    const handleDeleteMode = useCallback(() => {
        setModeType(modeType === "delete" ? "view" : "delete");
    }, [modeType, setModeType]);
    const handleReorderMode = useCallback(() => {
        setModeType(modeType === "reorder" ? "view" : "reorder");
    }, [modeType, setModeType]);
    const activeWiki = wikis.find((wiki) => wiki.uid === wikiUID && canAccessWiki(false, wiki.uid));

    useEffect(() => {
        let active = true;
        api.get(`/board/${project.uid}/secrets`, { params: { limit: 50 } })
            .then(({ data }) => {
                if (active && Array.isArray(data?.items)) {
                    setSecretCount(data.items.length);
                }
            })
            .catch(() => {
                // Non-fatal badge fetch
            });
        return () => {
            active = false;
        };
    }, [project.uid]);

    useEffect(() => {
        setTimeout(() => {
            updateUI();
        }, 200);
    }, [modeType, wikis, activeSection]);

    return (
        <Box className="mx-auto flex w-full max-w-7xl flex-col gap-3 p-3 md:p-4">
            {/* Top Header: Breadcrumb + Modern Segmented Section Switcher */}
            <div className="flex flex-wrap items-center justify-between gap-3">
                <nav
                    aria-label={t("common.Breadcrumb")}
                    className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground"
                >
                    <Link
                        to={ROUTES.BOARD.MAIN(project.uid)}
                        onClick={(event) => {
                            event.preventDefault();
                            navigate(ROUTES.BOARD.MAIN(project.uid));
                        }}
                        className="transition-colors hover:text-foreground hover:underline"
                    >
                        {t("board.Board")}
                    </Link>
                    <span aria-hidden="true" className="opacity-50">/</span>
                    <button
                        type="button"
                        onClick={() => setActiveSection("docs")}
                        className="transition-colors hover:text-foreground hover:underline"
                    >
                        {t("board.Wiki")}
                    </button>
                    {activeSection === "secrets" ? (
                        <>
                            <span aria-hidden="true" className="opacity-50">/</span>
                            <span className="font-medium text-foreground" aria-current="page">
                                {t("wiki.tabs.secrets", { defaultValue: "시크릿" })}
                            </span>
                        </>
                    ) : (
                        activeWiki && (
                            <>
                                <span aria-hidden="true" className="opacity-50">/</span>
                                <WikiBreadcrumbTitle key={activeWiki.uid} wiki={activeWiki} />
                            </>
                        )
                    )}
                </nav>

                <div
                    role="tablist"
                    aria-label={t("wiki.tabs.sections", { defaultValue: "위키 섹션" })}
                    className="inline-flex items-center gap-1 rounded-xl border bg-muted/40 p-1"
                >
                    <button
                        type="button"
                        role="tab"
                        aria-selected={activeSection === "docs"}
                        data-testid="wiki-section-docs"
                        onClick={() => setActiveSection("docs")}
                        className={cn(
                            "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-all",
                            activeSection === "docs"
                                ? "bg-background text-foreground shadow-sm"
                                : "text-muted-foreground hover:text-foreground"
                        )}
                    >
                        <BookOpenIcon className="h-3.5 w-3.5" />
                        <span>{t("wiki.tabs.docs", { defaultValue: "문서" })}</span>
                        <span className="rounded-full bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                            {wikis.length}
                        </span>
                    </button>
                    <button
                        type="button"
                        role="tab"
                        aria-selected={activeSection === "secrets"}
                        data-testid="wiki-section-secrets"
                        onClick={() => setActiveSection("secrets")}
                        className={cn(
                            "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-all",
                            activeSection === "secrets"
                                ? "bg-background text-foreground shadow-sm"
                                : "text-muted-foreground hover:text-foreground"
                        )}
                    >
                        <LockIcon className="h-3.5 w-3.5 text-primary" />
                        <span>{t("wiki.tabs.secrets", { defaultValue: "시크릿" })}</span>
                        {secretCount !== null && (
                            <span className="rounded-full bg-primary/10 px-1.5 py-0.5 text-[10px] font-semibold text-primary">
                                {secretCount}
                            </span>
                        )}
                    </button>
                </div>
            </div>

            {activeSection === "secrets" ? (
                <WikiSecretsPanel projectUID={project.uid} onCountChange={setSecretCount} />
            ) : wikis.length === 0 ? (
                <WikiEmptyState />
            ) : (
                <div className="flex flex-col gap-3">
                    {/* Modern Page Strip */}
                    <div className="flex items-center justify-between gap-2 rounded-xl border bg-card/70 px-2.5 py-1.5 shadow-sm">
                        <Box
                            id={wikiTabListId}
                            w="full"
                            className="min-w-0 flex-1 overflow-x-auto scrollbar-hide"
                        >
                            <Tabs.List
                                className="h-auto justify-start gap-1 border-none bg-transparent p-0"
                                onPointerDown={onPointerDown}
                            >
                                <WikiTabList />
                            </Tabs.List>
                        </Box>
                        <Flex items="center" gap="1" className="shrink-0 border-l pl-2">
                            <Button
                                variant={modeType !== "delete" ? "ghost" : "default"}
                                size="icon-sm"
                                title={t("wiki.Toggle delete mode")}
                                titleAlign="end"
                                onClick={handleDeleteMode}
                            >
                                <IconComponent icon="trash-2" size="4" />
                            </Button>
                            <Button
                                variant={modeType !== "reorder" ? "ghost" : "default"}
                                size="icon-sm"
                                title={t("wiki.Toggle reorder mode")}
                                titleAlign="end"
                                onClick={handleReorderMode}
                            >
                                <IconComponent icon="replace-all" size="4" />
                            </Button>
                            <WikiCreateButton />
                        </Flex>
                    </div>

                    {/* Active Wiki Document */}
                    {wikis.map((wiki) =>
                        wikiUID === wiki.uid && canAccessWiki(false, wiki.uid) ? (
                            <Tabs.Content key={`board-wiki-${wiki.uid}-content`} value={wiki.uid} className="mt-0">
                                <WikiContent wiki={wiki} />
                            </Tabs.Content>
                        ) : null
                    )}
                </div>
            )}
        </Box>
    );
}

function WikiBreadcrumbTitle({ wiki }: { wiki: ProjectWiki.TModel }) {
    const title = wiki.useField("title");
    return (
        <span className="min-w-0 truncate font-medium text-foreground" aria-current="page">
            {title}
        </span>
    );
}

export default WikiList;
