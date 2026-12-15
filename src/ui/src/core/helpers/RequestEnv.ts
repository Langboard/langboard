import type { AxiosRequestConfig } from "axios";
import type { TQueryOptions } from "./QueryMutation";

export type TRequestEnv = NonNullable<AxiosRequestConfig["env"]> &
    Pick<TQueryOptions, "interceptToast"> & {
        secretInput?: boolean;
        noToast?: boolean;
    };

// Only forward the toast preference from query/mutation options, never callbacks or cache data.
export function requestEnv(interceptToast?: boolean, env: TRequestEnv = {}): TRequestEnv {
    return interceptToast === undefined ? env : { ...env, interceptToast };
}
