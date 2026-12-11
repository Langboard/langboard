import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocation } from "react-router";
import { QUERY_NAMES } from "@/constants";
import { FormOnlyLayout } from "@/components/Layout";
import Button from "@/components/base/Button";
import Flex from "@/components/base/Flex";
import useActivateUser from "@/controllers/api/auth/useActivateUser";
import { useAuth } from "@/core/providers/AuthProvider";
import { ROUTES } from "@/core/routing/constants";
import { usePageHeader } from "@/core/providers/PageHeaderProvider";
import { usePageNavigateRef } from "@/core/hooks/usePageNavigate";
import { EHttpStatus } from "@langboard/core/enums";
import { AxiosError } from "axios";

type TActivateState =
    | { status: "loading" }
    | { status: "success"; email?: string }
    | { status: "already_active" }
    | { status: "invalid" };

function ActivatePage(): React.JSX.Element {
    const { setPageAliasRef } = usePageHeader();
    const [t] = useTranslation();
    const { currentUser, signOut } = useAuth();
    const navigate = usePageNavigateRef();
    const location = useLocation();
    const { mutate } = useActivateUser({ interceptToast: true });
    const [activateState, setActivateState] = useState<TActivateState>({ status: "loading" });
    const attemptedTokenRef = useRef<string | null>(null);

    useEffect(() => {
        setPageAliasRef.current(t("auth.Activate account"));
    }, [setPageAliasRef, t]);

    useEffect(() => {
        const searchParams = new URLSearchParams(location.search);
        const token = searchParams.get(QUERY_NAMES.SIGN_UP_ACTIVATE_TOKEN);

        if (!token) {
            setActivateState({ status: "invalid" });
            return;
        }

        if (attemptedTokenRef.current === token) {
            return;
        }
        attemptedTokenRef.current = token;
        setActivateState({ status: "loading" });

        mutate(
            { signup_token: token },
            {
                onSuccess: (data) => {
                    setActivateState({ status: "success", email: data?.email });
                },
                onError: (error) => {
                    const status = (error as AxiosError | undefined)?.response?.status;
                    if (status === EHttpStatus.HTTP_409_CONFLICT) {
                        setActivateState({ status: "already_active" });
                        return;
                    }
                    setActivateState({ status: "invalid" });
                },
            }
        );
    }, [location.search, mutate]);

    const goToSignIn = async () => {
        if (currentUser) {
            await signOut();
        }
        navigate(ROUTES.SIGN_IN.EMAIL, { smooth: true });
    };

    return (
        <FormOnlyLayout size="sm" useLogo>
            {activateState.status === "loading" && (
                <>
                    <h2 className="text-center text-2xl font-normal xs:text-3xl">{t("auth.Activate account")}</h2>
                    <p className="mt-6 text-center text-sm text-muted-foreground xs:text-base">{t("auth.activate.Processing activation")}</p>
                </>
            )}

            {activateState.status === "success" && (
                <>
                    <h2 className="text-center text-2xl font-normal xs:text-3xl">{t("auth.activate.Welcome to {app}!")}</h2>
                    {activateState.email && (
                        <p className="mt-4 text-center text-sm font-medium text-primary xs:text-base">{activateState.email}</p>
                    )}
                    <p className="mt-6 text-sm xs:text-base">
                        {t("auth.activate.Your account is now active and ready to go!")}&nbsp;
                        {t("auth.activate.Dive in and discover all the amazing features we have in store for you.")}
                    </p>
                    <p className="mt-4 text-sm xs:text-base">
                        {t("auth.activate.Simply sign in with your email and password to get started.")}
                    </p>
                    <Flex justify="center" gap="2" mt="8">
                        {currentUser && (
                            <Button variant="outline" onClick={() => navigate(ROUTES.AFTER_SIGN_IN, { smooth: true })}>
                                {t("common.Go to dashboard")}
                            </Button>
                        )}
                        <Button onClick={() => void goToSignIn()}>{t("auth.Sign in")}</Button>
                    </Flex>
                </>
            )}

            {activateState.status === "already_active" && (
                <>
                    <h2 className="text-center text-2xl font-normal xs:text-3xl">{t("auth.activate.Already active title")}</h2>
                    <p className="mt-6 text-center text-sm text-muted-foreground xs:text-base">
                        {t("auth.activate.Already active description")}
                    </p>
                    <Flex justify="center" gap="2" mt="8">
                        {currentUser && (
                            <Button variant="outline" onClick={() => navigate(ROUTES.AFTER_SIGN_IN, { smooth: true })}>
                                {t("common.Go to dashboard")}
                            </Button>
                        )}
                        <Button onClick={() => void goToSignIn()}>{t("auth.Sign in")}</Button>
                    </Flex>
                </>
            )}

            {activateState.status === "invalid" && (
                <>
                    <h2 className="text-center text-2xl font-normal xs:text-3xl">{t("auth.activate.Invalid link title")}</h2>
                    <p className="mt-6 text-center text-sm text-muted-foreground xs:text-base">
                        {t("auth.activate.Invalid link description")}
                    </p>
                    <Flex justify="center" gap="2" mt="8">
                        {currentUser && (
                            <Button variant="outline" onClick={() => navigate(ROUTES.AFTER_SIGN_IN, { smooth: true })}>
                                {t("common.Go to dashboard")}
                            </Button>
                        )}
                        <Button onClick={() => void goToSignIn()}>{t("auth.Sign in")}</Button>
                    </Flex>
                </>
            )}
        </FormOnlyLayout>
    );
}

export default ActivatePage;
