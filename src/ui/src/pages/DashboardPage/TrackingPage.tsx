import { useCallback, useEffect } from "react";
import Button from "@/components/base/Button";
import Box from "@/components/base/Box";
import Flex from "@/components/base/Flex";
import Loading from "@/components/base/Loading";
import { Utils } from "@langboard/core/utils";
import InfiniteScroller from "@/components/InfiniteScroller";
import useGetTrackingList from "@/controllers/api/dashboard/useGetTrackingList";
import { useTranslation } from "react-i18next";
import TrackingRow from "@/pages/DashboardPage/components/TrackingRow";
import { usePageHeader } from "@/core/providers/PageHeaderProvider";
import { ProjectCheckitem } from "@/core/models";
import MyWorkSubNav from "./components/MyWorkSubNav";
import { SkeletonTrackingPage } from "./components/DashboardPageSkeletons";

function TrackingPage(): React.JSX.Element {
    const { setPageAliasRef } = usePageHeader();
    const [t] = useTranslation();
    const { mutateAsync, checkitemUIDs, isLastPage, isFetchingRef, isPending, isIdle, isError } = useGetTrackingList();
    const isLoading = isIdle || isPending;
    const checkitems = ProjectCheckitem.Model.useModels((model) => checkitemUIDs.includes(model.uid), [checkitemUIDs]);
    const nextPage = useCallback(async () => {
        if (isFetchingRef.current || (isLastPage && !isError)) {
            return false;
        }

        try {
            await mutateAsync({});
            return true;
        } catch {
            return false;
        }
    }, [isLastPage, isError, mutateAsync, isFetchingRef]);

    useEffect(() => {
        setPageAliasRef.current(t("dashboard.Dashboard"));
    }, [setPageAliasRef, t]);

    return (
        <Box aria-busy={isLoading} className="mx-auto w-full max-w-5xl space-y-4 overflow-x-auto p-4">
            <MyWorkSubNav active="tracking" />
            <InfiniteScroller.Table.Default
                className="min-w-[720px]"
                columns={[
                    { name: t("dashboard.Checkitem"), className: "w-1/4 text-center" },
                    { name: t("dashboard.Card"), className: "w-1/4 text-center" },
                    { name: t("dashboard.Status"), className: "w-1/6 text-center" },
                    { name: t("dashboard.Started at"), className: "w-1/6 text-center" },
                    { name: t("dashboard.Time taken"), className: "w-1/6 text-center" },
                ]}
                scrollable={() => document.getElementById("main")}
                loadMore={nextPage}
                hasMore={!isLastPage && !isLoading && !isError}
                totalCount={checkitems.length}
                loader={
                    <Flex justify="center" mt={{ initial: "4", md: "6", lg: "8" }} key={Utils.String.Token.shortUUID()}>
                        <Loading size="3" variant="secondary" />
                    </Flex>
                }
            >
                {checkitems.map((checkitem) => (
                    <TrackingRow checkitem={checkitem} key={`tracking-list-${checkitem.uid}`} />
                ))}
            </InfiniteScroller.Table.Default>
            {isError && (
                <Flex role="alert" className="alert alert-vertical sm:alert-horizontal" justify="center" mt="4">
                    <span>{t("dashboard.Could not load tracking")}</span>
                    <Button className="btn btn-outline" variant="outline" disabled={isLoading} onClick={() => void nextPage()}>
                        {t("common.Retry")}
                    </Button>
                </Flex>
            )}
            {isLoading && !checkitems.length && <SkeletonTrackingPage />}
            {!isLoading && !isError && !checkitems.length && (
                <Flex justify="center" items="center" h="full" mt="2">
                    {t("dashboard.No checkitems")}
                </Flex>
            )}
        </Box>
    );
}

export default TrackingPage;
