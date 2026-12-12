import useProjectWorkload from "./useProjectWorkload";
import { isAxiosError } from "axios";
import { Routing } from "@langboard/core/constants";
import { api } from "@/core/helpers/Api";
import { TQueryOptions, useQueryMutation } from "@/core/helpers/QueryMutation";
import { Project, ProjectColumn } from "@/core/models";
import { deleteProjectModel } from "@/core/helpers/ModelHelper";
import { EHttpStatus, ESocketTopic } from "@langboard/core/enums";
import useAuthStore from "@/core/stores/AuthStore";

export type TProjectLifecycleFilter = "active" | "archived" | "trashed";

export interface IGetProjectsResponse {
    projects: Project.TModel[];
    columns: ProjectColumn.TModel[];
}

const useGetProjects = (
    options?: TQueryOptions<unknown, IGetProjectsResponse>,
    lifecycle: TProjectLifecycleFilter = "active"
) => {
    const { query, queryClient } = useQueryMutation();
    const actorUID = useAuthStore((state) => state.currentUser?.uid);
    const queryKey = lifecycle === "active" ? ["get-dashboard-projects", actorUID] : ["get-dashboard-projects", actorUID, lifecycle];

    const getProjects = async ({ signal }: { signal: AbortSignal }): Promise<IGetProjectsResponse | undefined> => {
        const identityVersion = useAuthStore.getState().getIdentityVersion();
        // Membership listings do not revoke a separately authorized direct board read.
        const previousProjectUIDs = new Set(
            queryClient.getQueryData<IGetProjectsResponse>(queryKey)?.projects.map((project) => project.uid) ?? []
        );
        try {
            const res = await api.get(Routing.API.DASHBOARD.PROJECTS, {
                signal,
                params: lifecycle !== "active" ? { lifecycle } : undefined,
                env: {
                    interceptToast: options?.interceptToast,
                } as never,
            });

            signal.throwIfAborted();
            if (
                !actorUID ||
                actorUID !== useAuthStore.getState().currentUser?.uid ||
                identityVersion !== useAuthStore.getState().getIdentityVersion()
            ) {
                throw new Error("Dashboard request no longer belongs to the current actor");
            }
            const projects = Project.Model.fromArray(res.data.projects, true);
            const columns = ProjectColumn.Model.fromArray(res.data.columns, true);
            const projectUIDs = new Set<string>(projects.map((project) => project.uid));

            const columnUIDs = new Set(columns.map((column) => column.uid));
            ProjectColumn.Model.getModels((column) => projectUIDs.has(column.project_uid) && !columnUIDs.has(column.uid)).forEach((column) =>
                ProjectColumn.Model.deleteModel(column.uid)
            );

            Project.Model.getModels((model) => previousProjectUIDs.has(model.uid) && !projectUIDs.has(model.uid)).forEach((model) => {
                deleteProjectModel(ESocketTopic.Dashboard, model.uid);
            });

            return { projects, columns };
        } catch (e) {
            if (!isAxiosError(e)) {
                throw e;
            }

            if (e.status === EHttpStatus.HTTP_404_NOT_FOUND) {
                return undefined;
            }

            throw e;
        }
    };

    const result = query(queryKey, getProjects, {
        ...options,
        // Retain the previous membership projection until AuthStore clears this actor's cache.
        gcTime: Infinity,
        retry: 0,
        staleTime: options?.staleTime ?? 30_000,
        refetchInterval: Infinity,
        refetchOnWindowFocus: options?.refetchOnWindowFocus ?? false,
    });
    const projectUIDs =
        result.data?.projects
            .map((project) => project.uid)
            .sort()
            .join(",") ?? "";
    useProjectWorkload(projectUIDs);
    return result;
};

export default useGetProjects;
