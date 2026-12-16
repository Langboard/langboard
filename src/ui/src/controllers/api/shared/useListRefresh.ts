import { useCallback, type Dispatch, type RefObject, type SetStateAction } from "react";
import { api, requestEnv } from "@/core/helpers/Api";

interface IListRefreshOptions {
    url: string;
    assigneeUID?: string;
    interceptToast?: boolean;
    isFetchingRef: RefObject<boolean>;
    limitRef: RefObject<number>;
    lastCurrentDateRef: RefObject<Date>;
    countNewRecords: number;
    setCountNewRecords: Dispatch<SetStateAction<number>>;
    loadFirstPage: (params: { page: number }) => Promise<unknown>;
    setPage?: Dispatch<SetStateAction<number>>;
}

export default function useListRefresh({
    url,
    assigneeUID,
    interceptToast,
    isFetchingRef,
    limitRef,
    lastCurrentDateRef,
    countNewRecords,
    setCountNewRecords,
    loadFirstPage,
    setPage,
}: IListRefreshOptions) {
    const refresh = useCallback(async () => {
        if (isFetchingRef.current || !countNewRecords) {
            return;
        }

        const curLimit = limitRef.current;
        const previousDate = lastCurrentDateRef.current;
        limitRef.current = countNewRecords;
        lastCurrentDateRef.current = new Date();

        try {
            await loadFirstPage({ page: 0 });
            setPage?.((prev) => prev + Math.ceil(countNewRecords / curLimit));
            setCountNewRecords(0);
        } catch (error) {
            lastCurrentDateRef.current = previousDate;
            throw error;
        } finally {
            limitRef.current = curLimit;
        }
    }, [setPage, loadFirstPage, countNewRecords, setCountNewRecords, isFetchingRef, limitRef, lastCurrentDateRef]);

    const checkOutdated = useCallback(
        async (referTime: Date) => {
            if (isFetchingRef.current) {
                return;
            }

            const res = await api.get(url, {
                params: {
                    assignee_uid: assigneeUID,
                    only_count: true,
                    refer_time: referTime,
                    page: 1,
                    limit: 1,
                },
                env: requestEnv(interceptToast),
            });

            if (typeof res.data.count_new_records === "number") {
                setCountNewRecords(res.data.count_new_records);
            }
        },
        [url, assigneeUID, interceptToast, isFetchingRef, setCountNewRecords]
    );

    return { refresh, checkOutdated };
}
