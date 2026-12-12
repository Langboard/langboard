import { lazy, Suspense } from "react";
import { QueryClientProvider } from "@tanstack/react-query";
import Router from "@/Router";
import Toast from "@/components/base/Toast";
import { AuthProvider } from "@/core/providers/AuthProvider";
import { SocketProvider } from "@/core/providers/SocketProvider";
import "@/i18n";
import { Outlet } from "react-router";
import { PageHeaderProvider } from "@/core/providers/PageHeaderProvider";
import { GlobalSocketHandlersSubscriber } from "@/core/providers/GlobalSocketHandlersSubscriber";
import { useAuth } from "@/core/providers/AuthProvider";
import { queryClient } from "@/core/helpers/QueryClient";
import { useBoardReminderInvalidation } from "@/controllers/api/board/boardReminderInvalidation";

const ProjectQuickSwitcher = lazy(() => import("@/pages/DashboardPage/components/ProjectQuickSwitcher"));

function App() {
    useBoardReminderInvalidation(queryClient);
    return (
        <QueryClientProvider client={queryClient}>
            <PageHeaderProvider>
                <Router>
                    <AuthProvider>
                        <SocketProvider>
                            <GlobalSocketHandlersSubscriber>
                                <Outlet />
                                <AuthenticatedProjectQuickSwitcher />
                                <Toast.Area richColors />
                            </GlobalSocketHandlersSubscriber>
                        </SocketProvider>
                    </AuthProvider>
                </Router>
            </PageHeaderProvider>
        </QueryClientProvider>
    );
}

function AuthenticatedProjectQuickSwitcher(): React.JSX.Element | null {
    const { currentUser } = useAuth();
    return currentUser ? (
        <Suspense fallback={null}>
            <ProjectQuickSwitcher />
        </Suspense>
    ) : null;
}

export default App;
