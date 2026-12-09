import { useTranslation } from "react-i18next";
import { DashboardStyledLayout } from "@/components/Layout";
import useAuthStore from "@/core/stores/AuthStore";
import NotificationCenterPage from "./index";

export default function ActorNotificationCenter() {
    const actorUID = useAuthStore((state) => state.currentUser?.uid);
    const [t] = useTranslation();
    return (
        <DashboardStyledLayout headerNavs={[]} headerTitle={t("notification.inbox.title")}>
            <NotificationCenterPage key={actorUID} />
        </DashboardStyledLayout>
    );
}
