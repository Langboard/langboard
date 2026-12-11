import Box from "@/components/base/Box";
import Button from "@/components/base/Button";
import Dialog from "@/components/base/Dialog";
import DropdownMenu from "@/components/base/DropdownMenu";
import Flex from "@/components/base/Flex";
import Input from "@/components/base/Input";
import Toast from "@/components/base/Toast";
import MoreMenu from "@/components/MoreMenu";
import { DISABLE_DRAGGING_ATTR } from "@/constants";
import useDeleteUserInSettings from "@/controllers/api/settings/users/useDeleteUserInSettings";
import useUpdateUserInSettings from "@/controllers/api/settings/users/useUpdateUserInSettings";
import setupApiErrorHandler from "@/core/helpers/setupApiErrorHandler";
import useRoleActionFilter from "@/core/hooks/useRoleActionFilter";
import { useAppSetting } from "@/core/providers/AppSettingProvider";
import { User } from "@/core/models";
import UserDetails from "@/pages/SettingsPage/components/users/UserDetails";
import { SettingRole } from "@/core/models/roles";
import { memo, useState } from "react";
import { useTranslation } from "react-i18next";

const UserMoreMenu = memo(({ user }: { user: User.TModel }) => {
    const { currentUser } = useAppSetting();
    const settingRoleActions = currentUser.useField("setting_role_actions");
    const { hasRoleAction } = useRoleActionFilter(settingRoleActions);
    const canDeleteUser = hasRoleAction(SettingRole.EAction.UserDelete);
    const canUpdateUser = hasRoleAction(SettingRole.EAction.UserUpdate);
    const canReadUser = hasRoleAction(SettingRole.EAction.UserRead);
    const canReadAudit = hasRoleAction(SettingRole.EAction.UserAuditRead);
    const [resetOpen, setResetOpen] = useState(false);

    if (!canDeleteUser && !canReadUser && !canUpdateUser) {
        return null;
    }

    const canResetPassword = canUpdateUser && user.uid !== currentUser.uid;

    return (
        <>
            <MoreMenu.Root
                triggerProps={{ className: "size-7", titleSide: "bottom", ...{ [DISABLE_DRAGGING_ATTR]: "" } }}
                contentProps={{ className: "w-min p-0", ...{ [DISABLE_DRAGGING_ATTR]: "" } }}
            >
                {canReadUser && <UserDetails user={user} canReadAudit={canReadAudit} />}
                {canResetPassword && (
                    <DropdownMenu.Item
                        onSelect={(event) => {
                            event.preventDefault();
                            setResetOpen(true);
                        }}
                    >
                        비밀번호 초기화
                    </DropdownMenu.Item>
                )}
                {canDeleteUser && <UserMoreMenuDelete user={user} />}
            </MoreMenu.Root>
            {canResetPassword && <UserResetPasswordDialog user={user} open={resetOpen} onOpenChange={setResetOpen} />}
        </>
    );
});

const UserResetPasswordDialog = memo(
    ({ user, open, onOpenChange }: { user: User.TModel; open: boolean; onOpenChange: (open: boolean) => void }) => {
        const [t] = useTranslation();
        const email = user.useField("email");
        const [mode, setMode] = useState<"first_login" | "manual">("first_login");
        const [password, setPassword] = useState("");
        const [passwordConfirm, setPasswordConfirm] = useState("");
        const [errorText, setErrorText] = useState("");
        const { mutateAsync, isPending } = useUpdateUserInSettings(user, { interceptToast: true });

        const resetForm = () => {
            setMode("first_login");
            setPassword("");
            setPasswordConfirm("");
            setErrorText("");
        };

        const handleOpenChange = (nextOpen: boolean) => {
            if (isPending) return;
            if (!nextOpen) resetForm();
            onOpenChange(nextOpen);
        };

        const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
            event.preventDefault();
            setErrorText("");

            if (mode === "manual") {
                const trimmed = password.trim();
                if (trimmed.length < 8) {
                    setErrorText("비밀번호는 8자 이상 입력해 주세요.");
                    return;
                }
                if (trimmed !== passwordConfirm.trim()) {
                    setErrorText("비밀번호 확인이 일치하지 않습니다.");
                    return;
                }
            }

            const payload = mode === "first_login" ? { reset_password_on_next_login: true } : { password: password.trim() };

            try {
                await mutateAsync(payload);
                Toast.Add.success(
                    mode === "first_login"
                        ? "비밀번호를 초기화했습니다. 다음 로그인 시 사용자가 직접 비밀번호를 설정합니다."
                        : "비밀번호를 변경했습니다."
                );
                resetForm();
                onOpenChange(false);
            } catch (error) {
                const messageRef = { message: "" };
                const { handle } = setupApiErrorHandler({}, messageRef);
                handle(error);
                setErrorText(messageRef.message || "비밀번호 초기화에 실패했습니다.");
            }
        };

        return (
            <Dialog.Root open={open} onOpenChange={handleOpenChange}>
                <Dialog.Content className="sm:max-w-md" aria-describedby="">
                    <form onSubmit={(event) => void handleSubmit(event)} className="space-y-4">
                        <Dialog.Header>
                            <Dialog.Title>비밀번호 초기화</Dialog.Title>
                            <p className="text-xs text-muted-foreground">{email}</p>
                        </Dialog.Header>

                        <div className="grid grid-cols-2 gap-2">
                            <Button
                                type="button"
                                size="sm"
                                variant={mode === "first_login" ? "default" : "outline"}
                                className="h-auto whitespace-normal py-2 text-xs"
                                onClick={() => {
                                    setMode("first_login");
                                    setErrorText("");
                                }}
                                disabled={isPending}
                            >
                                다음 로그인 시 직접 설정
                            </Button>
                            <Button
                                type="button"
                                size="sm"
                                variant={mode === "manual" ? "default" : "outline"}
                                className="h-auto whitespace-normal py-2 text-xs"
                                onClick={() => {
                                    setMode("manual");
                                    setErrorText("");
                                }}
                                disabled={isPending}
                            >
                                관리자가 직접 지정
                            </Button>
                        </div>

                        {mode === "first_login" ? (
                            <Box className="rounded-lg border bg-muted/40 p-3 text-xs leading-relaxed text-muted-foreground">
                                기존 비밀번호와 활성 세션을 초기화합니다. 사용자가 다음에 이메일로 로그인할 때 본인의 새 비밀번호를 직접 설정하게 됩니다.
                            </Box>
                        ) : (
                            <Flex direction="col" gap="3">
                                <div className="space-y-1">
                                    <label className="text-xs font-medium">새 비밀번호 (8자 이상)</label>
                                    <Input
                                        type="password"
                                        value={password}
                                        onChange={(e) => setPassword(e.target.value)}
                                        autoComplete="new-password"
                                        placeholder="새 비밀번호 입력"
                                        disabled={isPending}
                                        required
                                    />
                                </div>
                                <div className="space-y-1">
                                    <label className="text-xs font-medium">{t("auth.Confirm password")}</label>
                                    <Input
                                        type="password"
                                        value={passwordConfirm}
                                        onChange={(e) => setPasswordConfirm(e.target.value)}
                                        autoComplete="new-password"
                                        placeholder="비밀번호 다시 입력"
                                        disabled={isPending}
                                        required
                                    />
                                </div>
                            </Flex>
                        )}

                        {errorText && <p className="text-xs font-medium text-destructive">{errorText}</p>}

                        <Dialog.Footer className="gap-2">
                            <Button type="button" variant="secondary" onClick={() => handleOpenChange(false)} disabled={isPending}>
                                {t("common.Cancel")}
                            </Button>
                            <Button type="submit" disabled={isPending}>
                                {isPending ? "처리 중..." : mode === "first_login" ? "초기화하기" : "비밀번호 변경"}
                            </Button>
                        </Dialog.Footer>
                    </form>
                </Dialog.Content>
            </Dialog.Root>
        );
    }
);

const UserMoreMenuDelete = memo(({ user }: { user: User.TModel }) => {
    const [t] = useTranslation();
    const { mutateAsync } = useDeleteUserInSettings(user, { interceptToast: true });

    const deleteUser = (endCallback: (shouldClose: bool) => void) => {
        const promise = mutateAsync({});

        Toast.Add.promise(promise, {
            loading: t("common.Deleting..."),
            error: (error) => {
                const messageRef = { message: "" };
                const { handle } = setupApiErrorHandler({}, messageRef);

                handle(error);
                return messageRef.message;
            },
            success: () => {
                return t("successes.User deleted successfully.");
            },
            finally: () => {
                endCallback(true);
            },
        });
    };

    return (
        <MoreMenu.PopoverItem
            modal
            contentProps={{ align: "center", ...{ [DISABLE_DRAGGING_ATTR]: "" } }}
            menuName={t("settings.Delete user")}
            saveText={t("common.Delete")}
            saveButtonProps={{ variant: "destructive" }}
            onSave={deleteUser}
        >
            <Box mb="1" textSize={{ initial: "sm", sm: "base" }} weight="semibold" className="text-center">
                {t("ask.Are you sure you want to delete this user?")}
            </Box>
            <Box maxW="full" textSize="sm" weight="bold" className="text-center text-red-500">
                {t("common.deleteDescriptions.This action cannot be undone.")}
            </Box>
        </MoreMenu.PopoverItem>
    );
});

export default UserMoreMenu;
