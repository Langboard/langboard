import { api } from "@/core/helpers/Api";
import { TMutationOptions, useQueryMutation } from "@/core/helpers/QueryMutation";

export interface IFirstLoginPasswordForm {
    sign_token: string;
    email_token: string;
    password: string;
}

interface IFirstLoginPasswordResponse {
    access_token: string;
}

const useFirstLoginPassword = (options?: TMutationOptions<IFirstLoginPasswordForm, IFirstLoginPasswordResponse>) => {
    const { mutate } = useQueryMutation();

    const submitFirstLoginPassword = async (params: IFirstLoginPasswordForm) => {
        const res = await api.post("/auth/first-login-password", params, {
            env: {
                interceptToast: options?.interceptToast,
            } as never,
        });

        return res.data;
    };

    return mutate(["first-login-password"], submitFirstLoginPassword, {
        ...options,
        retry: 0,
    });
};

export default useFirstLoginPassword;
