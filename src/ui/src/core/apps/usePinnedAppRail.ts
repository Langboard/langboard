import useBoardAppCatalog from "@/controllers/api/board/useBoardAppCatalog";
import type { IActivityRailItem } from "@/components/Layout/ActivityRail";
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
    const items: IActivityRailItem[] = visiblePins.map((pin) => ({
        id: `app:${pin.key}`,
        placement: "apps",
        transfer: projectUID && userUID ? { appKey: pin.key, projectUID, userUID,
            enabled: catalog.data?.some((app) => app.key === pin.key && app.is_available !== false && app.binding?.state === "enabled" &&
                ["transfers.receive", "cards.read", "resources.read", "events.receive"].every((capability) =>
                    app.capabilities.includes(capability) && app.binding!.granted_capabilities.includes(capability))) ?? false } : undefined,
        icon: "puzzle",
        label: pin.name,
        mobile: "app",
        active: activeKey === pin.key,
        onClick: () => {
            if (onLaunch?.(pin.key)) return;
            const search = projectUID ? `?project_uid=${encodeURIComponent(projectUID)}` : "";
            navigate(`${ROUTES.APPS.DETAIL(pin.key)}${search}`);
        },
    }));
    return { ...preferences, items, overflowCount: Math.max(0, preferences.pins.length - visiblePins.length) };
}
