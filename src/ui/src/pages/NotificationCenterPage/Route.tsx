import { lazy } from "react";
import { AuthGuard } from "@/core/routing/AuthGuard";
import { ROUTES } from "@/core/routing/constants";

const ActorNotificationCenter = lazy(() => import("./ActorNotificationCenter"));

export default {
    workbench: true,
    routes: [
        {
            path: ROUTES.NOTIFICATION_CENTER,
            element: (
                <AuthGuard>
                    <ActorNotificationCenter />
                </AuthGuard>
            ),
        },
    ],
};
