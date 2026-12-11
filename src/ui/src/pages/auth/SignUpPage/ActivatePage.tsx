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
                    <p className="mt-6 text-center text-sm text-muted-foreground xs:text-base">계정 인증을 처리하고 있습니다...</p>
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
                                대시보드로 이동
                            </Button>
                        )}
                        <Button onClick={() => void goToSignIn()}>{t("auth.Sign in")}</Button>
                    </Flex>
                </>
            )}

            {activateState.status === "already_active" && (
                <>
                    <h2 className="text-center text-2xl font-normal xs:text-3xl">이미 활성화된 계정입니다</h2>
                    <p className="mt-6 text-center text-sm text-muted-foreground xs:text-base">
                        이메일 인증이 이미 완료된 계정입니다. 바로 로그인하여 이용하실 수 있습니다.
                    </p>
                    <Flex justify="center" gap="2" mt="8">
                        {currentUser && (
                            <Button variant="outline" onClick={() => navigate(ROUTES.AFTER_SIGN_IN, { smooth: true })}>
                                대시보드로 이동
                            </Button>
                        )}
                        <Button onClick={() => void goToSignIn()}>{t("auth.Sign in")}</Button>
                    </Flex>
                </>
            )}

            {activateState.status === "invalid" && (
                <>
                    <h2 className="text-center text-2xl font-normal xs:text-3xl">인증 링크가 유효하지 않습니다</h2>
                    <p className="mt-6 text-center text-sm text-muted-foreground xs:text-base">
                        링크가 만료되었거나 이미 사용된 인증 링크입니다. 로그인 화면에서 인증 메일을 다시 요청해 주세요.
                    </p>
                    <Flex justify="center" gap="2" mt="8">
                        {currentUser && (
                            <Button variant="outline" onClick={() => navigate(ROUTES.AFTER_SIGN_IN, { smooth: true })}>
                                대시보드로 이동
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
