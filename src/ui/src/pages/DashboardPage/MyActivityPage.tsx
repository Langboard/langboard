import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import Box from "@/components/base/Box";
import ActivityList from "@/components/ActivityList";
import { useAuth } from "@/core/providers/AuthProvider";
import { usePageHeader } from "@/core/providers/PageHeaderProvider";
import MyWorkSubNav from "./components/MyWorkSubNav";

function MyActivityPage(): React.JSX.Element {
    const [t] = useTranslation();
    const { currentUser } = useAuth();
    const { setPageAliasRef } = usePageHeader();

    useEffect(() => {
        setPageAliasRef.current(t("dashboard.My Activity"));
    }, [setPageAliasRef, t]);

    return (
        <Box className="mx-auto w-full max-w-5xl space-y-4 p-4">
            <MyWorkSubNav active="activity" />
            <div className="rounded-xl border border-border/70 bg-card/60 p-4 shadow-sm">
                <div className="mb-3 flex items-center justify-between border-b border-border/60 pb-3">
                    <h1 className="text-base font-semibold tracking-tight text-foreground">{t("dashboard.My Activity")}</h1>
                </div>
                {currentUser ? (
                    <ActivityList
                        form={{ listType: "ActivityModel", type: "user", user_uid: currentUser.uid }}
                        currentUser={currentUser}
                        outerClassName="max-h-[calc(100vh_-_theme(spacing.56))] px-1 pb-2"
                        viewType="user"
                    />
                ) : null}
            </div>
        </Box>
    );
}

export default MyActivityPage;
