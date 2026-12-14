import { api } from "@/core/helpers/Api";
import { TMutationOptions, useQueryMutation } from "@/core/helpers/QueryMutation";

export type TProjectLifecycleAction = "archive" | "restore" | "trash";

export interface IProjectLifecycleActionForm {
    project_uid: string;
    action: TProjectLifecycleAction;
    confirmed_title?: string;
}

export interface IProjectLifecycleActionResponse {
    project: {
        uid: string;
        archived_at?: string | null;
        trashed_at?: string | null;
    };
    lifecycle_state: "active" | "archived" | "trashed";
    purge_after_at: string | null;
}

const useProjectLifecycleAction = (
    options?: TMutationOptions<IProjectLifecycleActionForm, IProjectLifecycleActionResponse>
) => {
    const { mutate } = useQueryMutation();

    const runAction = async (params: IProjectLifecycleActionForm) => {
        const res = await api.post(`/board/${params.project_uid}/settings/${params.action}`, undefined, {
            params: params.confirmed_title ? { confirmed_title: params.confirmed_title } : undefined,
            env: {
                interceptToast: options?.interceptToast,
            } as never,
        });
        return res.data as IProjectLifecycleActionResponse;
    };

    return mutate(["project-lifecycle-action"], runAction, {
        ...options,
        retry: 0,
    });
};

export default useProjectLifecycleAction;
