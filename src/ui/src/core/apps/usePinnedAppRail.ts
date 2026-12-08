import { createElement } from "react";
import useBoardAppCatalog from "@/controllers/api/board/useBoardAppCatalog";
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
    const catalog = useBoardAppCatalog(projectUID ?? "", userUID, !!projectUID && preferences.pins.length > 0);
    const navigate = usePageNavigateRef();
    const visiblePins = preferences.pins.slice(0, MAX_RAIL_PINNED_APPS);
    const items: IActivityRailItem[] = visiblePins.map((pin) => {
        const matched = catalog.data?.find((app) => app.key === pin.key);
        return {
            id: `app:${pin.key}`,
            placement: "apps",
            transfer:
                projectUID && userUID
                    ? {
                          appKey: pin.key,
                          projectUID,
                          userUID,
                          enabled:
                              !!matched &&
                              matched.is_available !== false &&
                              matched.binding?.state === "enabled" &&
                              ["transfers.receive", "cards.read", "resources.read", "events.receive"].every(
                                  (capability) =>
                                      matched.capabilities.includes(capability) &&
                                      matched.binding!.granted_capabilities.includes(capability)
                              ),
                      }
                    : undefined,
            icon: "app-window",
            iconNode: createElement(AppRailIcon, {
                appKey: pin.key,
                name: pin.name,
                installation: matched?.installation,
                fallbackUrl: matched?.panel?.icon ?? undefined,
            }),
            label: pin.name,
            mobile: "app",
            active: activeKey === pin.key,
            onClick: () => {
                if (onLaunch?.(pin.key)) return;
                const search = projectUID ? `?project_uid=${encodeURIComponent(projectUID)}` : "";
                navigate(`${ROUTES.APPS.DETAIL(pin.key)}${search}`);
            },
        };
    });
    return { ...preferences, items, overflowCount: Math.max(0, preferences.pins.length - visiblePins.length) };
}
