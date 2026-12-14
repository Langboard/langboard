import { useState } from "react";
import { useTranslation } from "react-i18next";
import { useLocation } from "react-router";
import { QUERY_NAMES } from "@/constants";
import FormErrorMessage from "@/components/FormErrorMessage";
import Box from "@/components/base/Box";
import Button from "@/components/base/Button";
import Checkbox from "@/components/base/Checkbox";
import Flex from "@/components/base/Flex";
import Floating from "@/components/base/Floating";
import Form from "@/components/base/Form";
import Label from "@/components/base/Label";
import SubmitButton from "@/components/base/SubmitButton";
import useFirstLoginPassword from "@/controllers/api/auth/useFirstLoginPassword";
import useSignIn from "@/controllers/api/auth/useSignIn";
import useForm from "@/core/hooks/form/useForm";
import { useAuth } from "@/core/providers/AuthProvider";
import { ROUTES } from "@/core/routing/constants";
import { cn } from "@/core/utils/ComponentUtils";
import { usePageNavigateRef } from "@/core/hooks/usePageNavigate";
import { EHttpStatus } from "@langboard/core/enums";

export interface IPasswordformProps {
    signToken: string;
    emailToken: string;
    email: string;
    setEmail: (email: string) => void;
    requiresPasswordSetup?: boolean;
    className: string;
}

function PasswordForm({
    signToken,
    emailToken,
    email,
    setEmail,
    requiresPasswordSetup = false,
    className,
}: IPasswordformProps): React.JSX.Element {
    const [t] = useTranslation();
    const location = useLocation();
    const navigate = usePageNavigateRef();
    const [shouldShowPassword, setShouldShowPassword] = useState(false);
    const [setupPassword, setSetupPassword] = useState("");
    const [setupPasswordConfirm, setSetupPasswordConfirm] = useState("");
    const [setupError, setSetupError] = useState("");
    const { mutate } = useSignIn();
    const { mutate: mutateFirstLogin, isPending: isSettingPassword } = useFirstLoginPassword();
    const { signIn } = useAuth();
    const { errors, setErrors, isValidating, handleSubmit, formRef } = useForm({
        errorLangPrefix: "auth.errors",
        schema: {
            password: { required: true },
        },
        predefineValues: { sign_token: signToken, email_token: emailToken },
        mutate,
        mutateOnSuccess: (data) => {
            if (!data.access_token) {
                setErrors({ password: "errors.requests.VA1001" });
                setTimeout(() => {
                    formRef.current!.password.focus();
                }, 0);
                return;
            }

            const searchParams = new URLSearchParams(location.search);
            const redirectUrl = searchParams.get(QUERY_NAMES.REDIRECT) ?? ROUTES.AFTER_SIGN_IN;
            signIn(data.access_token, () => navigate(decodeURIComponent(redirectUrl), { smooth: true }));
        },
        apiErrorHandlers: {
            [EHttpStatus.HTTP_404_NOT_FOUND]: {
                after: (message) => {
                    setErrors({ password: message as string });
                    setTimeout(() => {
                        formRef.current!.password.focus();
                    }, 0);
                },
                toast: false,
            },
            [EHttpStatus.HTTP_406_NOT_ACCEPTABLE]: {
                after: () => {
                    setEmail("");
                    const searchParams = new URLSearchParams(location.search);
                    searchParams.delete(QUERY_NAMES.EMAIL_TOKEN);
                    navigate(`${ROUTES.SIGN_IN.EMAIL}?${searchParams.toString()}`, { replace: true });
                },
            },
            [EHttpStatus.HTTP_423_LOCKED]: {
                after: () => {
                    navigate(ROUTES.SIGN_UP.COMPLETE, { state: { email }, smooth: true });
                },
            },
        },
        useDefaultBadRequestHandler: true,
    });

    const handleFirstLoginSubmit = (event: React.FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        setSetupError("");
        const trimmed = setupPassword.trim();
        if (trimmed.length < 8) {
            setSetupError("비밀번호는 8자 이상 입력해 주세요.");
            return;
        }
        if (trimmed !== setupPasswordConfirm.trim()) {
            setSetupError("비밀번호 확인이 일치하지 않습니다.");
            return;
        }
        mutateFirstLogin(
            {
                sign_token: signToken,
                email_token: emailToken,
                password: trimmed,
            },
            {
                onSuccess: (data) => {
                    if (!data.access_token) {
                        setSetupError("비밀번호 설정에 실패했습니다. 다시 시도해 주세요.");
                        return;
                    }
                    const searchParams = new URLSearchParams(location.search);
                    const redirectUrl = searchParams.get(QUERY_NAMES.REDIRECT) ?? ROUTES.AFTER_SIGN_IN;
                    signIn(data.access_token, () => navigate(decodeURIComponent(redirectUrl), { smooth: true }));
                },
                onError: () => {
                    setSetupError("비밀번호 설정 중 오류가 발생했습니다. 이미 비밀번호가 설정된 계정이라면 일반 로그인을 이용해 주세요.");
                },
            }
        );
    };

    const backToEmail = () => {
        setEmail("");
        const searchParams = new URLSearchParams(location.search);
        searchParams.delete(QUERY_NAMES.EMAIL_TOKEN);
        navigate(`${ROUTES.SIGN_IN.EMAIL}?${searchParams.toString()}`, { smooth: true });
    };

    const toFindPassword = () => {
        const searchParams = new URLSearchParams(location.search);

        navigate(`${ROUTES.ACCOUNT_RECOVERY.NAME}?${searchParams.toString()}`, { state: { email }, smooth: true });
    };

    const busy = isValidating || isSettingPassword;

    return (
        <>
            <Box className={className}>
                <h2 className="text-4xl font-normal">{requiresPasswordSetup ? t("auth.firstLogin.Title") : t("auth.Welcome")}</h2>
                {requiresPasswordSetup && (
                    <p className="mt-2 text-sm text-muted-foreground">{t("auth.firstLogin.Description")}</p>
                )}
                <Button
                    type="button"
                    id="back-to-email-btn"
                    variant="outline"
                    size="sm"
                    className="mt-4"
                    onClick={backToEmail}
                    title={t("common.Sign in with another email")}
                    disabled={busy}
                >
                    {email}
                </Button>
            </Box>
            {requiresPasswordSetup ? (
                <Form.Root className={cn("mt-11 xs:mt-0 space-y-4", className)} onSubmit={handleFirstLoginSubmit}>
                    <Form.Field name="new-password">
                        <Floating.LabelInput
                            type={shouldShowPassword ? "text" : "password"}
                            label={t("auth.firstLogin.New password label")}
                            value={setupPassword}
                            onChange={(e) => setSetupPassword(e.target.value)}
                            autoFocus
                            autoComplete="new-password"
                            disabled={busy}
                            required
                        />
                    </Form.Field>
                    <Form.Field name="confirm-password">
                        <Floating.LabelInput
                            type={shouldShowPassword ? "text" : "password"}
                            label={t("auth.Confirm password")}
                            value={setupPasswordConfirm}
                            onChange={(e) => setSetupPasswordConfirm(e.target.value)}
                            autoComplete="new-password"
                            disabled={busy}
                            required
                        />
                    </Form.Field>
                    {setupError && <p className="text-xs font-medium text-destructive">{setupError}</p>}
                    <Label display="flex" mt="2" gap="2" cursor="pointer" className="select-none">
                        <Checkbox onClick={() => setShouldShowPassword((prev) => !prev)} disabled={busy} />
                        {t("auth.Show password")}
                    </Label>
                    <Flex items="center" gap="3" justify="end" mt="6">
                        <SubmitButton type="submit" isValidating={busy}>
                            {t("auth.firstLogin.Submit")}
                        </SubmitButton>
                    </Flex>
                </Form.Root>
            ) : (
                <Form.Root className={cn("mt-11 xs:mt-0", className)} onSubmit={handleSubmit} ref={formRef}>
                    <Form.Field name="password">
                        <Floating.LabelInput
                            type={shouldShowPassword ? "text" : "password"}
                            label={t("user.Password")}
                            isFormControl
                            autoFocus
                            autoComplete="password"
                            disabled={busy}
                        />
                        {errors.password && <FormErrorMessage error={errors.password} icon="circle-alert" />}
                    </Form.Field>
                    <Label display="flex" mt="3" gap="2" cursor="pointer" className="select-none">
                        <Checkbox onClick={() => setShouldShowPassword((prev) => !prev)} disabled={busy} />
                        {t("auth.Show password")}
                    </Label>
                    <Flex items="center" gap="3" justify={{ initial: "between", xs: "end" }} mt="8">
                        <Button type="button" variant="ghost" disabled={busy} onClick={toFindPassword}>
                            {t("auth.Forgot password?")}
                        </Button>
                        <SubmitButton type="submit" isValidating={busy}>
                            {t("common.Next")}
                        </SubmitButton>
                    </Flex>
                </Form.Root>
            )}
        </>
    );
}

export default PasswordForm;
