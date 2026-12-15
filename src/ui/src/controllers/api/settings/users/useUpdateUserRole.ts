import { Routing } from "@langboard/core/constants";
import { api } from "@/core/helpers/Api";
import { TMutationOptions, useQueryMutation } from "@/core/helpers/QueryMutation";
import { User } from "@/core/models";
import { Utils } from "@langboard/core/utils";

export interface IUpdateUserRoleForm {
    actions: string[];
}

const routes = {
    api_key: { path: Routing.API.SETTINGS.USERS.UPDATE_API_KEY_ROLE, key: "update-user-api-key-role" },
    mcp: { path: Routing.API.SETTINGS.USERS.UPDATE_MCP_ROLE, key: "update-user-mcp-role" },
    setting: { path: Routing.API.SETTINGS.USERS.UPDATE_SETTING_ROLE, key: "update-user-setting-role" },
};

const useUpdateUserRole = (user: User.TModel, role: keyof typeof routes, options?: TMutationOptions<IUpdateUserRoleForm>) => {
    const { mutate } = useQueryMutation();

    const updateRole = async (params: IUpdateUserRoleForm) => {
        const url = Utils.String.format(routes[role].path, { user_uid: user.uid });
        const res = await api.put(url, params, {
            env: {
                interceptToast: options?.interceptToast,
            } as never,
        });

        return res.data;
    };

    return mutate([routes[role].key], updateRole, {
        ...options,
        retry: 0,
    });
};

export default useUpdateUserRole;
