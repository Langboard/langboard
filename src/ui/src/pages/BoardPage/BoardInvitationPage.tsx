import Box from "@/components/base/Box";
import Button from "@/components/base/Button";
import Flex from "@/components/base/Flex";
import { FormOnlyLayout } from "@/components/Layout";
import { QUERY_NAMES } from "@/constants";
import useAcceptProjectInvitation from "@/controllers/api/board/useAcceptProjectInvitation";
import useDeclineProjectInvitation from "@/controllers/api/board/useDeclineProjectInvitation";
import useGetProjectInvitation from "@/controllers/api/board/useGetProjectInvitation";
import setupApiErrorHandler from "@/core/helpers/setupApiErrorHandler";
import { usePageNavigateRef } from "@/core/hooks/usePageNavigate";
import { useAuth } from "@/core/providers/AuthProvider";
import { usePageHeader } from "@/core/providers/PageHeaderProvider";
import { ROUTES } from "@/core/routing/constants";
import { EHttpStatus } from "@langboard/core/enums";
import { useEffect, useRef, useState } from "react";
import { Trans, useTranslation } from "react-i18next";
import { useLocation } from "react-router";

function BoardInvitationPage() {
    const { setPageAliasRef } = usePageHeader();
    const [t] = useTranslation();
    const { currentUser, signOut } = useAuth();
    const location = useLocation();
    const navigate = usePageNavigateRef();
    const searchParams = new URLSearchParams(location.search);
    const token = searchParams.get(QUERY_NAMES.PROJCT_INVITATION_TOKEN);
    const [isValidating, setIsValidating] = useState(false);
    const [isLoading, setIsLoading] = useState(true);
    const [loadFailed, setLoadFailed] = useState(false);
    const [projectTitle, setProjectTitle] = useState("");
    const fetchedTokenRef = useRef<string | null>(null);
    const { mutate: getProjectInvitationMutate } = useGetProjectInvitation({ interceptToast: true });
    const { mutate: acceptProjectInvitation } = useAcceptProjectInvitation();
    const { mutate: declineProjectInvitation } = useDeclineProjectInvitation();

    useEffect(() => {
        setPageAliasRef.current(t("project.invitations.Project invitation"));
    }, [setPageAliasRef, t]);

    useEffect(() => {
        if (!token) {
            setIsLoading(false);
            setLoadFailed(true);
            return;
        }

        if (fetchedTokenRef.current === token) {
            return;
        }
        fetchedTokenRef.current = token;
        setIsLoading(true);
        setLoadFailed(false);

        getProjectInvitationMutate(
            { token },
            {
                onSuccess: (data) => {
                    setProjectTitle(data.project.title);
                    setIsLoading(false);
                },
                onError: () => {
                    setIsLoading(false);
                    setLoadFailed(true);
                },
            }
        );
    }, [getProjectInvitationMutate, token]);

    const switchAccount = async () => {
        const redirectParams = new URLSearchParams();
        redirectParams.set(QUERY_NAMES.REDIRECT, `${location.pathname}${location.search}`);
        await signOut();
        navigate(`${ROUTES.SIGN_IN.EMAIL}?${redirectParams.toString()}`, { replace: true, smooth: true });
    };

    const accept = () => {
        if (!token) {
            setLoadFailed(true);
            return;
        }

        if (isValidating) {
            return;
        }

        setIsValidating(true);

        acceptProjectInvitation(
            { token },
            {
                onSuccess: (data) => {
                    navigate(ROUTES.BOARD.MAIN(data.project_uid));
                },
                onError: (error) => {
                    const { handle } = setupApiErrorHandler({
                        [EHttpStatus.HTTP_406_NOT_ACCEPTABLE]: {
                            after: () => setLoadFailed(true),
                        },
                    });

                    handle(error);
                },
                onSettled: () => {
                    setIsValidating(false);
                },
            }
        );
    };

    const decline = () => {
        if (!token) {
            setLoadFailed(true);
            return;
        }

        if (isValidating) {
            return;
        }

        setIsValidating(true);

        declineProjectInvitation(
            { token },
            {
                onSuccess: () => {
                    navigate(ROUTES.DASHBOARD.PROJECTS.ALL);
                },
                onError: (error) => {
                    const { handle } = setupApiErrorHandler({
                        [EHttpStatus.HTTP_406_NOT_ACCEPTABLE]: {
                            after: () => setLoadFailed(true),
                        },
                    });

                    handle(error);
                },
                onSettled: () => {
                    setIsValidating(false);
                },
            }
        );
    };

    return (
        <FormOnlyLayout size="sm" useLogo>
            {isLoading && (
                <>
                    <h2 className="text-center text-lg font-normal xs:text-2xl">{t("project.invitations.Project invitation")}</h2>
                    <p className="mt-6 text-center text-sm text-muted-foreground xs:text-base">{t("project.invitations.Checking invitation")}</p>
                </>
            )}

            {!isLoading && loadFailed && (
                <>
                    <h2 className="text-center text-lg font-normal xs:text-2xl">{t("project.invitations.Not found title")}</h2>
                    <p className="mt-6 text-center text-sm text-muted-foreground xs:text-base">
                        {t("project.invitations.Not found description", { email: currentUser?.email ?? "-" })}
                    </p>
                    <Flex justify="center" gap="2" mt="8">
                        <Button variant="outline" onClick={() => navigate(ROUTES.DASHBOARD.PROJECTS.ALL, { smooth: true })}>
                            {t("common.Go to dashboard")}
                        </Button>
                        <Button onClick={() => void switchAccount()}>{t("project.invitations.Sign in with another account")}</Button>
                    </Flex>
                </>
            )}

            {!isLoading && !loadFailed && projectTitle && (
                <>
                    <h2 className="text-center text-lg font-normal xs:text-2xl">
                        <Trans
                            i18nKey={"project.invitations.You have been invited to join <highlight>{projectTitle}</highlight>"}
                            values={{ projectTitle: projectTitle }}
                            components={{ highlight: <Box as="span" weight="semibold" /> }}
                        />
                    </h2>
                    <p className="mt-8 text-base xs:text-lg">{t("project.invitations.Do you want to join this project?")}&nbsp;</p>
                    <Flex justify="center" mt="8" gap="1">
                        <Button variant="destructive" onClick={decline} disabled={isValidating}>
                            {t("project.invitations.Decline")}
                        </Button>
                        <Button onClick={accept} disabled={isValidating}>
                            {t("project.invitations.Aceept")}
                        </Button>
                    </Flex>
                </>
            )}
        </FormOnlyLayout>
    );
}

export default BoardInvitationPage;
