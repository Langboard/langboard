import { useTranslation } from "react-i18next";
import { memo, useCallback, useEffect, useMemo, useState } from "react";
import { EHttpStatus } from "@langboard/core/enums";
import { useDashboard } from "@/core/providers/DashboardProvider";
import ProjectDiscoveryPage from "@/pages/DashboardPage/components/ProjectDiscoveryPage";
import { usePageHeader } from "@/core/providers/PageHeaderProvider";
import useGetProjects, { type TProjectLifecycleFilter } from "@/controllers/api/dashboard/useGetProjects";
import setupApiErrorHandler from "@/core/helpers/setupApiErrorHandler";
import { usePageNavigateRef } from "@/core/hooks/usePageNavigate";
import { ROUTES } from "@/core/routing/constants";
import useUserProjectAssignedHandlers from "@/controllers/socket/user/useUserProjectAssignedHandlers";
import useSwitchSocketHandlers from "@/core/hooks/useSwitchSocketHandlers";

interface IProjectPageProps {
    updateStarredProjects: React.DispatchWithoutAction;
    scrollAreaUpdater: [number, React.DispatchWithoutAction];
}

const ProjectPage = memo(({ updateStarredProjects, scrollAreaUpdater }: IProjectPageProps): React.JSX.Element => {
    const navigate = usePageNavigateRef();
    const { setPageAliasRef } = usePageHeader();
    const [t] = useTranslation();
    const { currentUser, socket } = useDashboard();
    const [lifecycle, setLifecycle] = useState<TProjectLifecycleFilter>("active");
    const { data, error, isFetching, isLoading, refetch } = useGetProjects(undefined, lifecycle);

    const handleLoadError = useCallback(
        (error: unknown) => {
            const { handle } = setupApiErrorHandler({
                [EHttpStatus.HTTP_403_FORBIDDEN]: {
                    after: () => navigate(ROUTES.ERROR(EHttpStatus.HTTP_403_FORBIDDEN), { replace: true }),
                },
                [EHttpStatus.HTTP_404_NOT_FOUND]: {
                    after: () => navigate(ROUTES.ERROR(EHttpStatus.HTTP_404_NOT_FOUND), { replace: true }),
                },
            });

            handle(error);
        },
        [navigate]
    );

    const reloadProjects = useCallback(async () => {
        const result = await refetch();
        if (result.error) {
            handleLoadError(result.error);
            return false;
        }

        return true;
    }, [handleLoadError, refetch]);

    useEffect(() => {
        setPageAliasRef.current(t("dashboard.Dashboard"));
    }, [setPageAliasRef, t]);

    useEffect(() => {
        if (error) {
            handleLoadError(error);
        }
    }, [error, handleLoadError]);

    const projectAssignedHandlers = useMemo(
        () =>
            useUserProjectAssignedHandlers({
                currentUser,
                callback: () => {
                    reloadProjects();
                },
            }),
        [currentUser, reloadProjects]
    );
    useSwitchSocketHandlers({ socket, handlers: projectAssignedHandlers, dependencies: [projectAssignedHandlers] });

    return (
        <ProjectDiscoveryPage
            userUID={currentUser.uid}
            projectsData={data}
            isProjectsFetching={isFetching}
            isProjectsLoading={isLoading}
            hasProjectsError={!!error}
            onRetryProjects={reloadProjects}
            lifecycle={lifecycle}
            onLifecycleChange={setLifecycle}
            updateStarredProjects={updateStarredProjects}
            scrollAreaUpdater={scrollAreaUpdater}
        />
    );
});

export default ProjectPage;
