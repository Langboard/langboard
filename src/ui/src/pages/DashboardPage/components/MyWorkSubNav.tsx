import { useTranslation } from "react-i18next";
import { usePageLocation } from "@/core/hooks/usePageLocation";
import { usePageNavigateRef } from "@/core/hooks/usePageNavigate";
import { ROUTES } from "@/core/routing/constants";
import IconComponent from "@/components/base/IconComponent";
import { cn } from "@/core/utils/ComponentUtils";

export type TMyWorkSubTab = "my-work" | "cards" | "tracking";

export default function MyWorkSubNav({ active }: { active: TMyWorkSubTab }) {
    const [t] = useTranslation();
    const navigate = usePageNavigateRef();
    const location = usePageLocation();

    const tabs: { id: TMyWorkSubTab | "activity"; label: string; icon: string; onClick: () => void; isActive: boolean }[] = [
        {
            id: "my-work",
            label: t("dashboard.My Work"),
            icon: "list-checks",
            onClick: () => navigate(ROUTES.DASHBOARD.MY_WORK, { smooth: true }),
            isActive: active === "my-work",
        },
        {
            id: "cards",
            label: t("dashboard.Cards"),
            icon: "layout-dashboard",
            onClick: () => navigate(ROUTES.DASHBOARD.CARDS, { smooth: true }),
            isActive: active === "cards",
        },
        {
            id: "tracking",
            label: t("dashboard.Tracking"),
            icon: "clock",
            onClick: () => navigate(ROUTES.DASHBOARD.TRACKING, { smooth: true }),
            isActive: active === "tracking",
        },
        {
            id: "activity",
            label: t("dashboard.My Activity"),
            icon: "history",
            onClick: () => navigate(`${location.pathname}/my-activity`),
            isActive: false,
        },
    ];

    return (
        <nav
            aria-label={t("dashboard.My Work")}
            className="flex flex-wrap items-center gap-1 border-b pb-3"
        >
            {tabs.map((tab) => (
                <button
                    key={tab.id}
                    type="button"
                    aria-current={tab.isActive ? "page" : undefined}
                    onClick={tab.onClick}
                    className={cn(
                        "inline-flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium transition-colors",
                        tab.isActive
                            ? "bg-muted text-foreground"
                            : "text-muted-foreground hover:bg-muted/60 hover:text-foreground"
                    )}
                >
                    <IconComponent icon={tab.icon} size="4" />
                    <span>{tab.label}</span>
                </button>
            ))}
        </nav>
    );
}
