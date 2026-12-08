import { createElement } from "react";
import useBoardAppCatalog, { type CatalogApp } from "@/controllers/api/board/useBoardAppCatalog";
import type { IActivityRailItem } from "@/components/Layout/ActivityRail";
import AppRailIcon from "@/components/AppRailIcon";
import { usePageNavigateRef } from "@/core/hooks/usePageNavigate";
import { ROUTES } from "@/core/routing/constants";
import useSyncedPinnedApps from "./useSyncedPinnedApps";

const MAX_RAIL_PINNED_APPS = 4;

export default function usePinnedAppRail({
    userUID,
    projectUID,
    activeKey,
    onLaunch,
}: {
    userUID?: string;
    projectUID?: string;
    activeKey?: string;
    onLaunch?: (key: string) => boolean;
}) {
    const preferences = useSyncedPinnedApps(userUID);
    const catalog = useBoardAppCatalog(projectUID ?? "", userUID, !!projectUID);
    const navigate = usePageNavigateRef();

    let entries: { key: string; name: string; matched?: CatalogApp }[];
    let totalCount: number;

    if (projectUID) {
        // On a board, only show apps installed/enabled on THIS board (local board bindings + globally enabled board apps).
        const enabledBoardApps = (catalog.data ?? []).filter(
            (app) => app.is_available !== false && app.binding?.state === "enabled" && !!app.panel?.url
        );
        const pinOrder = new Map(preferences.pins.map((pin, idx) => [pin.key, idx]));
        const ordered = [...enabledBoardApps].sort((a, b) => {
            const aIdx = pinOrder.get(a.key) ?? Number.MAX_SAFE_INTEGER;
            const bIdx = pinOrder.get(b.key) ?? Number.MAX_SAFE_INTEGER;
            if (aIdx !== bIdx) return aIdx - bIdx;
            return a.name.localeCompare(b.name);
        });
        totalCount = ordered.length;
        entries = ordered.slice(0, MAX_RAIL_PINNED_APPS).map((app) => ({
            key: app.key,
            name: app.name,
            matched: app,
        }));
    } else {
        totalCount = preferences.pins.length;
        entries = preferences.pins.slice(0, MAX_RAIL_PINNED_APPS).map((pin) => ({
            key: pin.key,
            name: pin.name,
        }));
    }

    const items: IActivityRailItem[] = entries.map(({ key, name, matched }) => ({
        id: `app:${key}`,
        placement: "apps",
        icon: "app-window",
        iconNode: createElement(AppRailIcon, {
            appKey: key,
            name,
            installation: matched?.installation,
            fallbackUrl: matched?.panel?.icon ?? undefined,
        }),
        label: name,
        mobile: "app",
        active: activeKey === key,
        onClick: () => {
            // Board-installed apps always open in the board side panel and never redirect away.
            if (projectUID) {
                onLaunch?.(key);
                return;
            }
            if (onLaunch?.(key)) return;
            navigate(ROUTES.APPS.DETAIL(key));
        },
    }));

    return { ...preferences, items, overflowCount: Math.max(0, totalCount - entries.length) };
}
