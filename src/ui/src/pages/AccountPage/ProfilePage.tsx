import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import AvatarGeneration from "@/components/AvatarGeneration";
import AvatarUploader from "@/components/AvatarUploader";
import Button from "@/components/base/Button";
import FormErrorMessage from "@/components/FormErrorMessage";
import Box from "@/components/base/Box";
import Flex from "@/components/base/Flex";
import Form from "@/components/base/Form";
import Input from "@/components/base/Input";
import Label from "@/components/base/Label";
import SubmitButton from "@/components/base/SubmitButton";
import Toast from "@/components/base/Toast";
import useUpdateProfile from "@/controllers/api/account/useUpdateProfile";
import useGetAuthProvider from "@/controllers/api/auth/useGetAuthProvider";
import { api } from "@/core/helpers/Api";
import useForm from "@/core/hooks/form/useForm";
import { Utils } from "@langboard/core/utils";
import { useAccountSetting } from "@/core/providers/AccountSettingProvider";
import { usePageHeader } from "@/core/providers/PageHeaderProvider";

function ProfilePage(): React.JSX.Element {
    const { setPageAliasRef } = usePageHeader();
    const { currentUser, updatedUser } = useAccountSetting();
    const [t] = useTranslation();
    const { mutate } = useUpdateProfile();
    const { data: authProvider } = useGetAuthProvider();
    const avatar = currentUser.useField("avatar");
    const avatarRevision = currentUser.useField("avatar_revision") ?? 0;
    const avatarRevisionRef = useRef(String(avatarRevision));
    const [avatarVersion, setAvatarVersion] = useState(0);
    const [isLinkingOidc, setIsLinkingOidc] = useState(false);
    const dataTransferRef = useRef(new DataTransfer());
    const isAvatarDeletedRef = useRef(false);
    const { errors, isValidating, handleSubmit, formRef, focusComponentRef } = useForm({
        errorLangPrefix: "myAccount.errors",
        schema: {
            firstname: {
                required: true,
            },
            lastname: {
                required: true,
            },
            affiliation: {},
            position: {},
            contact: {},
            bio: {},
            working_hours: {},
            avatar: { mimeType: "image/*" },
            delete_avatar: {},
            expected_avatar_revision: {},
        },
        inputRefs: {
            avatar: dataTransferRef,
            delete_avatar: isAvatarDeletedRef,
            expected_avatar_revision: avatarRevisionRef,
        },
        mutate,
        mutateOnSuccess: () => {
            dataTransferRef.current.items.clear();
            isAvatarDeletedRef.current = false;
            avatarRevisionRef.current = String(currentUser.avatar_revision);
            updatedUser();
            Toast.Add.success(t("successes.Profile updated successfully."));
        },
        mutateOnSettled: () => {
            if (!focusComponentRef.current) {
                return;
            }

            setTimeout(() => {
                if (Utils.Type.isElement(focusComponentRef.current)) {
                    focusComponentRef.current.focus();
                } else if (Utils.Type.isString(focusComponentRef.current)) {
                    formRef.current?.[focusComponentRef.current]?.focus();
                }
            }, 0);
        },
        useDefaultBadRequestHandler: true,
    });

    useEffect(() => {
        setPageAliasRef.current(t("myAccount.Profile"));
    }, [setPageAliasRef, t]);

    return (
        <>
            <h2 className="scroll-m-20 border-b pb-3 text-2xl font-semibold">{t("myAccount.Profile")}</h2>
            <Form.Root onSubmit={handleSubmit} ref={formRef}>
                <Flex justify="center" mt="8">
                    <AvatarUploader
                        userInitials={Utils.String.getInitials(currentUser.firstname, currentUser.lastname)}
                        key={avatarVersion}
                        initialAvatarUrl={avatar}
                        dataTransferRef={dataTransferRef}
                        isDeletedRef={isAvatarDeletedRef}
                        isValidating={isValidating}
                        canRevertUrl
                        onChange={() => {
                            avatarRevisionRef.current = String(currentUser.avatar_revision);
                        }}
                        onDeleted={() => {
                            avatarRevisionRef.current = String(currentUser.avatar_revision);
                        }}
                        rootClassName="max-w-screen-xs"
                        avatarSize={{
                            initial: "3xl",
                            md: "4xl",
                        }}
                    />
                </Flex>
                <Flex
                    gap="10"
                    mt="6"
                    items={{
                        initial: "center",
                        md: "start",
                    }}
                    direction={{
                        initial: "col",
                        md: "row",
                    }}
                    justify={{
                        md: "center",
                    }}
                >
                    <Flex direction="col" gap="4" w="full" className="max-w-sm">
                        <Label display="grid" w="full" items="center" gap="1.5">
                            <Box>{t("user.Username")}</Box>
                            <Input disabled defaultValue={currentUser.username} />
                        </Label>
                        <Label display="grid" w="full" items="center" gap="1.5">
                            <Box>{t("user.Email")}</Box>
                            <Input disabled defaultValue={currentUser.email} />
                        </Label>
                        <Form.Field name="firstname">
                            <Label display="grid" w="full" items="center" gap="1.5">
                                <Box>{t("user.First Name")}</Box>
                                <Input autoComplete="firstname" isFormControl disabled={isValidating} defaultValue={currentUser.firstname} />
                            </Label>
                            {errors.firstname && <FormErrorMessage error={errors.firstname} />}
                        </Form.Field>
                        <Form.Field name="lastname">
                            <Label display="grid" w="full" items="center" gap="1.5">
                                <Box>{t("user.Last Name")}</Box>
                                <Input autoComplete="lastname" isFormControl disabled={isValidating} defaultValue={currentUser.lastname} />
                            </Label>
                            {errors.lastname && <FormErrorMessage error={errors.lastname} />}
                        </Form.Field>
                        <Form.Field name="affiliation">
                            <Label display="grid" w="full" items="center" gap="1.5">
                                <Box>{t("user.Affiliation")}</Box>
                                <Input
                                    autoComplete="affiliation"
                                    isFormControl
                                    placeholder={t("user.What organization are you affiliated with?")}
                                    disabled={isValidating}
                                    defaultValue={currentUser.affiliation}
                                />
                            </Label>
                        </Form.Field>
                        <Form.Field name="position">
                            <Label display="grid" w="full" items="center" gap="1.5">
                                <Box>{t("user.Position")}</Box>
                                <Input
                                    autoComplete="position"
                                    isFormControl
                                    placeholder={t("user.What is your position in your organization?")}
                                    disabled={isValidating}
                                    defaultValue={currentUser.position}
                                />
                            </Label>
                        </Form.Field>
                        <Form.Field name="contact">
                            <Label display="grid" w="full" items="center" gap="1.5">
                                <Box>{t("user.Contact")}</Box>
                                <Input
                                    autoComplete="tel"
                                    isFormControl
                                    placeholder={t("user.Contact placeholder")}
                                    disabled={isValidating}
                                    defaultValue={currentUser.contact}
                                />
                            </Label>
                        </Form.Field>
                        <Form.Field name="working_hours">
                            <Label display="grid" w="full" items="center" gap="1.5">
                                <Box>{t("user.Working hours")}</Box>
                                <Input
                                    isFormControl
                                    placeholder={t("user.Working hours placeholder")}
                                    disabled={isValidating}
                                    defaultValue={currentUser.working_hours}
                                />
                            </Label>
                        </Form.Field>
                        <Form.Field name="bio">
                            <Label display="grid" w="full" items="center" gap="1.5">
                                <Box>{t("user.Bio")}</Box>
                                <Input
                                    isFormControl
                                    placeholder={t("user.Bio placeholder")}
                                    disabled={isValidating}
                                    defaultValue={currentUser.bio}
                                />
                            </Label>
                        </Form.Field>
                    </Flex>
                </Flex>
                <Flex items="center" justify="center" gap="3" mt="8">
                    <SubmitButton type="submit" isValidating={isValidating}>
                        {t("common.Save")}
                    </SubmitButton>
                </Flex>
            </Form.Root>
            <Flex justify="center" mt="4">
                <AvatarGeneration
                    base="/account/avatar"
                    revisionKey={`${avatar}:${avatarRevision}`}
                    canUpdate
                    disabled={isValidating}
                    onPersisted={(snapshot) => {
                        dataTransferRef.current.items.clear();
                        isAvatarDeletedRef.current = false;
                        currentUser.avatar = snapshot.avatar ?? undefined;
                        currentUser.avatar_revision = snapshot.avatar_revision;
                        avatarRevisionRef.current = String(snapshot.avatar_revision);
                        setAvatarVersion((value) => value + 1);
                        updatedUser();
                    }}
                />
            </Flex>
            {(authProvider?.oidc_enabled || !!authProvider?.oidc_providers?.length) && (
                <Flex justify="center" mt="8" className="flex-wrap gap-2">
                    {[
                        ...(authProvider?.oidc_enabled ? [{ issuer: "", name: t("common.Connect company SSO") }] : []),
                        ...(authProvider?.oidc_providers ?? []),
                    ].map(({ issuer, name }) => (
                        <Button
                            key={issuer}
                            type="button"
                            variant="outline"
                            disabled={isLinkingOidc}
                            onClick={async () => {
                                setIsLinkingOidc(true);
                                try {
                                    const { data } = await api.get<{ authorize_url: string }>("/auth/oidc/link/login", {
                                        params: { issuer: issuer || undefined },
                                    });
                                    if (!data.authorize_url) throw new Error("OIDC authorization URL is missing");
                                    window.location.assign(data.authorize_url);
                                } catch {
                                    setIsLinkingOidc(false);
                                    Toast.Add.error(t("common.Could not connect company SSO. Please try again."));
                                }
                            }}
                        >
                            {name}
                        </Button>
                    ))}
                </Flex>
            )}
        </>
    );
}

export default ProfilePage;
