import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useParams, useSearchParams } from "react-router";
import { useTranslation } from "react-i18next";
import { ArrowLeft, ArrowUp, ArrowDown, ChevronRight, Pin, Plug, Workflow, X } from "lucide-react";
import AppPackageIcon, { type PackageInstallation } from "@/components/AppPackageIcon";
import Button from "@/components/base/Button";
import Input from "@/components/base/Input";
import Loading from "@/components/base/Loading";
import { DashboardStyledLayout } from "@/components/Layout";
import { api } from "@/core/helpers/Api";
import { ROUTES } from "@/core/routing/constants";
import { usePageNavigateRef } from "@/core/hooks/usePageNavigate";
import usePinnedAppRail from "@/core/apps/usePinnedAppRail";
import { MAX_PINNED_APPS } from "@/core/stores/UserSettingsStore";

interface CatalogApp {
    key: string;
    kind?: "composition";
    composition_key?: string;
    modules?: CatalogApp[];
    is_enabled?: boolean;
    revision?: string;
    builtin?: boolean;
    name: string;
    description: string;
    version?: string;
    capabilities?: string[];
    is_installed?: boolean;
    repository?: string;
    source?: "official" | "manual" | "registered";
    installation?: PackageInstallation | null;
}
interface Catalog {
    items: CatalogApp[];
    official: CatalogApp[];
    next_cursor: string | null;
    effective_mode: string;
    can_manage_installation: boolean;
}

const categories = ["development", "collaboration", "operations"] as const;
type TAppStoreGroup = "all" | "builtin" | "integrations" | "installed";

export default function AppStore({ userUID }: { userUID: string }) {
    const [t] = useTranslation();
    const { appKey } = useParams();
    const [search, setSearch] = useSearchParams();
    const navigate = usePageNavigateRef();
    const projectUID = search.get("project_uid") ?? undefined;
    const compositionKey = appKey ? (search.get("composition_key") ?? undefined) : undefined;
    const pinnedApps = usePinnedAppRail({ userUID, projectUID });
    const after = appKey ? undefined : (search.get("after") ?? undefined);
    const term = search.get("q")?.trim() ?? "";
    const catalogSearch = appKey ? undefined : term || undefined;
    const selectedCategory = categories.find((category) => category === search.get("category"));
    const catalogCategory = appKey ? undefined : selectedCategory;
    const valid =
        (!compositionKey || (compositionKey === appKey && /^[a-z][a-z0-9_-]{0,31}$/.test(compositionKey))) &&
        (!appKey || /^[a-z][a-z0-9_-]{0,31}$/.test(appKey)) &&
        (!projectUID || /^[A-Za-z0-9]{11}$/.test(projectUID));
    const query = useQuery({
        queryKey: ["user-app-catalog-compositions", userUID, projectUID, appKey, compositionKey, after, catalogSearch, catalogCategory],
        enabled: valid,
        queryFn: async ({ signal }) =>
            (
                await api.get<Catalog>("/apps/catalog", {
                    signal,
                    params: {
                        include_compositions: true,
                        project_uid: projectUID,
                        key: compositionKey ? undefined : appKey,
                        composition_key: compositionKey,
                        after,
                        q: catalogSearch,
                        category: catalogCategory,
                    },
                })
            ).data,
        retry: 0,
        gcTime: 0,
    });
    const moduleSearch = new URLSearchParams(search);
    moduleSearch.delete("composition_key");
    moduleSearch.delete("after");
    const suffix = moduleSearch.size ? `?${moduleSearch}` : "";
    const detailURL = (app: CatalogApp) => {
        const params = new URLSearchParams(moduleSearch);
        if (app.kind === "composition") params.set("composition_key", app.key);
        return `${ROUTES.APPS.DETAIL(app.key)}${params.size ? `?${params}` : ""}`;
    };
    const catalog = query.data;
    const apps = new Map<string, CatalogApp>();
    for (const app of catalog?.official ?? []) apps.set(`${app.kind ?? "module"}:${app.key}`, app);
    for (const app of catalog?.items ?? []) {
        const identity = `${app.kind ?? "module"}:${app.key}`;
        apps.set(identity, { ...apps.get(identity), ...app });
    }
    const selected = appKey ? apps.get(`${compositionKey ? "composition" : "module"}:${appKey}`) : undefined;
    const isPinned = pinnedApps.pins.some((pin) => pin.key === selected?.key);
    const listURL = `${ROUTES.APPS.ROUTE}${suffix}`;
    const nextSearch = new URLSearchParams(moduleSearch);
    if (catalog?.next_cursor) nextSearch.set("after", catalog.next_cursor);
    const updateCatalogFilters = (form: HTMLFormElement) => {
        const data = new FormData(form);
        const params = new URLSearchParams(search);
        params.delete("after");
        for (const name of ["q", "category"]) {
            const value = String(data.get(name) ?? "").trim();
            if (value) params.set(name, value);
            else params.delete(name);
        }
        setSearch(params);
    };
    const icon = (entry: CatalogApp) => {
        const app = entry.modules?.find((module) => module.installation) ?? entry.modules?.[0] ?? entry;
        return (
            <AppPackageIcon
                appKey={app.key}
                installation={app.installation}
                fallbackUrl={
                    app.repository && app.source !== "manual" && app.source !== "registered"
                        ? `https://github.com/${app.repository}/releases/latest/download/icon-light.svg`
                        : undefined
                }
                fallbackDarkUrl={
                    app.repository && app.source !== "manual" && app.source !== "registered"
                        ? `https://github.com/${app.repository}/releases/latest/download/icon-dark.svg`
                        : undefined
                }
            />
        );
    };
    const [appGroup, setAppGroup] = useState<TAppStoreGroup>("all");
    const pinnedKeys = new Set(pinnedApps.pins.map((pin) => pin.key));
    const allApps = [...apps.values()];
    const filteredApps = allApps.filter((app) => {
        if (appGroup === "builtin") return app.builtin === true;
        if (appGroup === "integrations") return app.builtin !== true;
        if (appGroup === "installed") return app.is_installed === true || !!app.installation || pinnedKeys.has(app.key);
        return true;
    });
    const showBuiltinTools = !term && !selectedCategory && (appGroup === "all" || appGroup === "builtin");
    return (
        <DashboardStyledLayout
            headerNavs={[]}
            headerTitle={t("settings.App store")}
            activityRailItems={[
                { icon: "house", label: t("dashboard.Projects"), mobile: "primary", onClick: () => navigate(ROUTES.DASHBOARD.PROJECTS.ALL) },
                ...(projectUID
                    ? [
                          {
                              icon: "columns-3",
                              label: t("appStore.Board"),
                              mobile: "primary" as const,
                              onClick: () => navigate(ROUTES.BOARD.MAIN(projectUID)),
                          },
                      ]
                    : []),
                ...pinnedApps.items,
                { icon: "store", label: t("settings.App store"), placement: "apps", mobile: "add", active: true, onClick: () => navigate(listURL) },
                { icon: "settings", label: t("settings.App settings"), placement: "bottom", onClick: () => navigate(ROUTES.SETTINGS.ROUTE) },
            ]}
        >
            <section className="mx-auto w-full max-w-5xl space-y-6 p-4 sm:p-6" aria-label={t("settings.App store")}>
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <h1 className="text-2xl font-semibold">{t("settings.App store")}</h1>
                    {catalog?.can_manage_installation && (
                        <Button asChild variant="outline" className="min-h-11">
                            <Link to={ROUTES.SETTINGS.APP_PACKAGES}>{t("appStore.Manage installation")}</Link>
                        </Button>
                    )}
                </div>
                {!appKey && valid && catalog?.effective_mode !== "disabled" && (
                    <form
                        role="search"
                        className="flex flex-wrap items-center gap-2"
                        onSubmit={(event) => {
                            event.preventDefault();
                            updateCatalogFilters(event.currentTarget);
                        }}
                    >
                        <Input
                            key={term}
                            type="search"
                            name="q"
                            defaultValue={term}
                            maxLength={120}
                            aria-label={t("settings.Search apps")}
                            placeholder={t("settings.Search apps")}
                            className="input min-h-11"
                            wrapperProps={{ className: "min-w-0 flex-1" }}
                        />
                        <Button type="submit" variant="outline" className="min-h-11">
                            {t("dashboard.Search")}
                        </Button>
                        <select
                            name="category"
                            aria-label={t("appStore.Category")}
                            value={selectedCategory ?? ""}
                            className="select h-11 max-w-full rounded-md border border-input bg-background px-3 text-sm"
                            onChange={(event) => {
                                if (event.currentTarget.form) updateCatalogFilters(event.currentTarget.form);
                            }}
                        >
                            <option value="">{t("appStore.All categories")}</option>
                            {categories.map((category) => (
                                <option key={category} value={category}>
                                    {t(`appStore.categories.${category}`)}
                                </option>
                            ))}
                        </select>
                    </form>
                )}
                {!!pinnedApps.pins.length && (
                    <section aria-label={t("appStore.Your shortcuts")} className="rounded-xl border bg-card p-4">
                        <h2 className="mb-3 font-semibold">{t("appStore.Your shortcuts")}</h2>
                        <p className="mb-3 text-sm text-muted-foreground">{t("appStore.Shortcut storage")}</p>
                        <ol className="space-y-2">
                            {pinnedApps.pins.map((pin, index) => (
                                <li key={pin.key} className="flex min-w-0 items-center gap-1">
                                    <Link
                                        className="min-w-0 flex-1 truncate rounded p-2 text-sm hover:bg-accent"
                                        to={`${ROUTES.APPS.DETAIL(pin.key)}${suffix}`}
                                    >
                                        {pin.name}
                                    </Link>
                                    <Button
                                        size="icon"
                                        variant="ghost"
                                        className="min-h-11 min-w-11"
                                        disabled={pinnedApps.busy || index === 0}
                                        aria-label={t("appStore.Earlier shortcut", { name: pin.name })}
                                        onClick={() => pinnedApps.move(pin.key, -1)}
                                    >
                                        <ArrowUp className="size-4" />
                                    </Button>
                                    <Button
                                        size="icon"
                                        variant="ghost"
                                        className="min-h-11 min-w-11"
                                        disabled={pinnedApps.busy || index === pinnedApps.pins.length - 1}
                                        aria-label={t("appStore.Later shortcut", { name: pin.name })}
                                        onClick={() => pinnedApps.move(pin.key, 1)}
                                    >
                                        <ArrowDown className="size-4" />
                                    </Button>
                                    <Button
                                        size="icon"
                                        variant="ghost"
                                        className="min-h-11 min-w-11"
                                        aria-label={t("appStore.Remove shortcut", { name: pin.name })}
                                        disabled={pinnedApps.busy}
                                        onClick={() => pinnedApps.toggle(pin)}
                                    >
                                        <X className="size-4" />
                                    </Button>
                                </li>
                            ))}
                        </ol>
                    </section>
                )}
                {pinnedApps.error && (
                    <div role="alert" className="space-y-2 rounded-xl border p-3 text-sm">
                        <p>{t("appStore.Shortcut sync unavailable")}</p>
                        <Button variant="outline" className="min-h-11" onClick={pinnedApps.retry}>
                            {t("common.Retry")}
                        </Button>
                    </div>
                )}
                {!valid || query.isError ? (
                    <div role="alert" className="rounded-xl border p-4">
                        <p>{t("appStore.Catalog unavailable")}</p>
                        {valid && (
                            <Button className="mt-3 min-h-11" variant="outline" disabled={query.isFetching} onClick={() => void query.refetch()}>
                                {t("common.Retry")}
                            </Button>
                        )}
                    </div>
                ) : !catalog ? (
                    <div role="status">
                        <Loading variant="secondary" size="2" animate="pulse" />
                    </div>
                ) : catalog.effective_mode === "disabled" ? (
                    <p role="status">{t("appStore.Disabled by policy")}</p>
                ) : appKey ? (
                    selected ? (
                        <article className="space-y-6 rounded-xl border bg-card p-6">
                            <Button asChild variant="ghost" className="min-h-11">
                                <Link to={listURL}>
                                    <ArrowLeft className="mr-2 size-4" />
                                    {t("appStore.All apps")}
                                </Link>
                            </Button>
                            <div className="flex items-center gap-4">
                                {icon(selected)}
                                <div className="min-w-0">
                                    <h2 className="break-words text-xl font-semibold">{selected.name}</h2>
                                    <p className="text-sm text-muted-foreground">
                                        {selected.kind === "composition"
                                            ? t("appStore.Logical app")
                                            : (selected.version ?? t("appStore.Not installed"))}{" "}
                                        ·{" "}
                                        {selected.kind === "composition"
                                            ? t("appStore.Modules", { count: selected.modules?.length ?? 0 })
                                            : t(
                                                  selected.source === "manual"
                                                      ? "appStore.Manual app"
                                                      : selected.source === "registered"
                                                        ? "appStore.Registered app"
                                                        : "appStore.Official app"
                                              )}
                                    </p>
                                </div>
                            </div>
                            <p className="break-words text-sm text-muted-foreground">{selected.description}</p>
                            {selected.modules && (
                                <section aria-label={t("appStore.App modules")} className="space-y-3">
                                    <h3 className="font-medium">{t("appStore.App modules")}</h3>
                                    <p className="text-sm text-muted-foreground">{t("appStore.Module consent")}</p>
                                    <ul className="space-y-3">
                                        {selected.modules.map((module) => (
                                            <li key={module.key} className="space-y-2 rounded-lg border p-3">
                                                <h4 className="break-words font-medium">{module.name}</h4>
                                                <p className="break-all text-xs text-muted-foreground">
                                                    {module.key} · {module.version ?? t("appStore.Built-in module")}
                                                </p>
                                                <p className="text-sm">
                                                    {t(module.is_enabled ? "appStore.Module enabled" : "appStore.Module disabled")}
                                                </p>
                                                {!!module.capabilities?.length && (
                                                    <p className="break-words text-sm">
                                                        {t("appStore.Requested capabilities")}: {module.capabilities.join(", ")}
                                                    </p>
                                                )}
                                                {module.is_enabled && !module.builtin && (
                                                    <Button asChild variant="outline" className="min-h-11">
                                                        <Link to={detailURL(module)}>{t("appStore.View module", { name: module.name })}</Link>
                                                    </Button>
                                                )}
                                            </li>
                                        ))}
                                    </ul>
                                </section>
                            )}
                            {!!selected.capabilities?.length && (
                                <div>
                                    <h3 className="mb-2 font-medium">{t("appStore.Requested capabilities")}</h3>
                                    <ul className="space-y-1 text-sm text-muted-foreground">
                                        {selected.capabilities.map((scope) => (
                                            <li key={scope} className="break-all">
                                                {scope}
                                            </li>
                                        ))}
                                    </ul>
                                </div>
                            )}
                            {selected.is_installed && selected.kind !== "composition" && (
                                <div className="space-y-2">
                                    <Button
                                        variant="outline"
                                        className="min-h-11"
                                        aria-pressed={isPinned}
                                        disabled={pinnedApps.busy || (!isPinned && pinnedApps.pins.length >= MAX_PINNED_APPS)}
                                        onClick={() => pinnedApps.toggle(selected)}
                                    >
                                        <Pin className="mr-2 size-4" />
                                        {t(isPinned ? "appStore.Unpin from rail" : "appStore.Pin to rail")}
                                    </Button>
                                    {!isPinned && pinnedApps.pins.length >= MAX_PINNED_APPS && (
                                        <p className="text-sm text-muted-foreground">{t("appStore.Shortcut limit", { count: MAX_PINNED_APPS })}</p>
                                    )}
                                </div>
                            )}
                            <p className="text-sm text-muted-foreground">{t("appStore.Separate consent")}</p>
                            {selected.is_installed && projectUID ? (
                                <Button asChild className="min-h-11">
                                    <Link to={ROUTES.BOARD.SETTINGS_PAGE(projectUID, "apps")}>{t("appStore.Configure on board")}</Link>
                                </Button>
                            ) : (
                                <p className="text-sm">
                                    {t(selected.is_installed ? "appStore.Choose board" : "appStore.Administrator installation required")}
                                </p>
                            )}
                        </article>
                    ) : (
                        <p role="status">{t("appStore.App unavailable")}</p>
                    )
                ) : (
                    <>
                        <p className="text-sm text-muted-foreground">{t("appStore.Discovery description")}</p>
                        <div role="tablist" aria-label={t("appStore.Category")} className="flex flex-wrap items-center gap-1.5">
                            {(
                                [
                                    { id: "all", label: t("appStore.All apps") },
                                    { id: "builtin", label: t("appStore.groups.builtin") },
                                    { id: "integrations", label: t("appStore.groups.integrations") },
                                    { id: "installed", label: t("appStore.groups.installed") },
                                ] as const
                            ).map((tab) => (
                                <Button
                                    key={tab.id}
                                    type="button"
                                    size="sm"
                                    role="tab"
                                    aria-selected={appGroup === tab.id}
                                    variant={appGroup === tab.id ? "default" : "outline"}
                                    onClick={() => setAppGroup(tab.id)}
                                >
                                    {tab.label}
                                </Button>
                            ))}
                        </div>
                        {showBuiltinTools && (
                            <section aria-label={t("appStore.groups.builtin")} className="space-y-2.5">
                                <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                                    {t("appStore.groups.builtin")}
                                </h2>
                                <div className="grid gap-3 md:grid-cols-2">
                                    <Link
                                        to={ROUTES.SETTINGS.ROUTE}
                                        className="flex min-h-20 min-w-0 items-center gap-4 rounded-xl border bg-card p-4 transition-colors hover:bg-accent"
                                    >
                                        <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted text-foreground">
                                            <Plug className="size-5" aria-hidden="true" />
                                        </span>
                                        <div className="min-w-0 flex-1">
                                            <h3 className="truncate font-semibold">{t("appStore.builtinTools.mcpTitle")}</h3>
                                            <p className="mt-0.5 line-clamp-1 text-sm text-muted-foreground">
                                                {t("appStore.builtinTools.mcpDescription")}
                                            </p>
                                        </div>
                                        <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                                    </Link>
                                    <Link
                                        to={ROUTES.SETTINGS.WORKFLOW_STAGES}
                                        className="flex min-h-20 min-w-0 items-center gap-4 rounded-xl border bg-card p-4 transition-colors hover:bg-accent"
                                    >
                                        <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted text-foreground">
                                            <Workflow className="size-5" aria-hidden="true" />
                                        </span>
                                        <div className="min-w-0 flex-1">
                                            <h3 className="truncate font-semibold">{t("appStore.builtinTools.workflowTitle")}</h3>
                                            <p className="mt-0.5 line-clamp-1 text-sm text-muted-foreground">
                                                {t("appStore.builtinTools.workflowDescription")}
                                            </p>
                                        </div>
                                        <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                                    </Link>
                                </div>
                            </section>
                        )}
                        {(appGroup !== "builtin" || filteredApps.length > 0) && (
                            <section aria-label={t("appStore.groups.integrations")} className="space-y-2.5">
                                {appGroup === "all" && (
                                    <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                                        {t("appStore.groups.integrations")}
                                    </h2>
                                )}
                                <div className="grid gap-3 md:grid-cols-2">
                                    {filteredApps.map((app) => (
                                        <Link
                                            key={`${app.kind ?? "module"}:${app.key}`}
                                            to={detailURL(app)}
                                            className={
                                                "flex min-h-24 min-w-0 items-center gap-4 rounded-xl border bg-card p-4 transition-colors " +
                                                "hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                            }
                                        >
                                            {icon(app)}
                                            <div className="min-w-0 flex-1">
                                                <h2 className="truncate font-semibold">{app.name}</h2>
                                                <p className="mt-1 line-clamp-1 text-sm text-muted-foreground">{app.description}</p>
                                                <p className="mt-1 text-xs text-muted-foreground">
                                                    {app.kind === "composition"
                                                        ? t("appStore.Modules", { count: app.modules?.length ?? 0 })
                                                        : t(app.is_installed ? "appStore.Installed" : "appStore.Not installed")}
                                                </p>
                                            </div>
                                            <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
                                        </Link>
                                    ))}
                                </div>
                            </section>
                        )}
                        {!filteredApps.length && !showBuiltinTools && <p role="status">{t("appStore.No apps")}</p>}
                        {!apps.size && appGroup === "all" && <p role="status">{t("appStore.No apps")}</p>}
                        {catalog.next_cursor && (
                            <Button asChild variant="outline" className="min-h-11">
                                <Link to={`${ROUTES.APPS.ROUTE}?${nextSearch}`}>{t("appStore.Next page")}</Link>
                            </Button>
                        )}
                    </>
                )}
            </section>
        </DashboardStyledLayout>
    );
}
