/* eslint-disable @typescript-eslint/no-explicit-any */
import useListRefresh from "./useListRefresh";
import { TGetListForm } from "@/controllers/api/shared/types";
import { getListRequestData } from "@/controllers/api/shared/utils";
import { api, requestEnv } from "@/core/helpers/Api";
import { TMutationOptions, useQueryMutation } from "@/core/helpers/QueryMutation";
import { BaseModel } from "@/core/models/Base";
import { TCreatedAtModel, TCreatedAtModelName } from "@/core/models/ModelRegistry";
import { useCallback, useRef, useState } from "react";

export interface IUseGetPaginatedListProps<TModelName extends TCreatedAtModelName> {
    form: TGetListForm<TModelName>;
    limit: number;
    lastCurrentDateRef: React.RefObject<Date>;
    prepareData?: (
        records: Omit<TCreatedAtModel<IUseGetPaginatedListProps<TModelName>["form"]["listType"]>, keyof Omit<BaseModel<any>, "uid">>[],
        data: any
    ) => void;
}

const useGetPaginatedList = <TModelName extends TCreatedAtModelName>(
    { form, limit, lastCurrentDateRef, prepareData }: IUseGetPaginatedListProps<TModelName>,
    options?: TMutationOptions
) => {
    const { mutate } = useQueryMutation();
    const [countNewRecords, setCountNewRecords] = useState(0);
    const isFetchingRef = useRef(false);
    const limitRef = useRef(limit);

    const [model, url] = getListRequestData(form);
    const assigneeUID = "assignee_uid" in form ? form.assignee_uid : undefined;

    const getPaginatedList = useCallback(async () => {
        if (isFetchingRef.current) {
            return {};
        }

        isFetchingRef.current = true;
        try {
            const res = await api.get(url, {
                params: {
                    assignee_uid: assigneeUID,
                    refer_time: lastCurrentDateRef.current,
                    limit: limitRef.current,
                },
                env: requestEnv(options?.interceptToast),
            });

            if (res.data.records) {
                prepareData?.(res.data.records, res.data);
            }

            model.fromArray(res.data.records, true);

            if (typeof res.data.count_new_records === "number") {
                setCountNewRecords(res.data.count_new_records);
            }

            return {};
        } finally {
            isFetchingRef.current = false;
        }
    }, [url, model, assigneeUID, lastCurrentDateRef, prepareData, options?.interceptToast]);

    const { refresh, checkOutdated } = useListRefresh({
        url,
        assigneeUID,
        interceptToast: options?.interceptToast,
        isFetchingRef,
        limitRef,
        lastCurrentDateRef,
        countNewRecords,
        setCountNewRecords,
        loadFirstPage: getPaginatedList,
    });

    const result = mutate([`get-paginated-list-${url.replace(/\//g, "-")}`], getPaginatedList, {
        ...options,
        retry: 0,
    });

    return { ...result, countNewRecords, refresh, checkOutdated };
};

export default useGetPaginatedList;
