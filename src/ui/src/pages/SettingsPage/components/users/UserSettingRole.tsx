import Button from "@/components/base/Button";
import Checkbox from "@/components/base/Checkbox";
import Flex from "@/components/base/Flex";
import Toast from "@/components/base/Toast";
import Tooltip from "@/components/base/Tooltip";
import Box from "@/components/base/Box";
import Popover from "@/components/base/Popover";
import IconComponent from "@/components/base/IconComponent";
import useUpdateUserInSettings from "@/controllers/api/settings/users/useUpdateUserInSettings";
import useUpdateUserRole from "@/controllers/api/settings/users/useUpdateUserRole";
import { createApiErrorMessageHandler } from "@/core/helpers/setupApiErrorHandler";
import { usePageNavigateRef } from "@/core/hooks/usePageNavigate";
import useRoleActionFilter from "@/core/hooks/useRoleActionFilter";
import { useAppSetting } from "@/core/providers/AppSettingProvider";
import { User } from "@/core/models";
import { SettingRole } from "@/core/models/roles";
import { ROLE_ALL_GRANTED } from "@/core/models/roles/base";
import { ROUTES } from "@/core/routing/constants";
import { EHttpStatus } from "@langboard/core/enums";
import { Utils } from "@langboard/core/utils";
import { useState } from "react";
import { useTranslation } from "react-i18next";

const allActions = Object.values(SettingRole.EAction);
const ACTION_TYPE_MAP = {
    read: allActions.filter((action) => action.endsWith("_read")),
    create: allActions.filter((action) => action.endsWith("_create")),
    update: allActions.filter((action) => action.endsWith("_update")),
    delete: allActions.filter((action) => action.endsWith("_delete")),
};

function UserSettingRole({ user, fullAccessEmails }: { user: User.TModel; fullAccessEmails: string[] }) {
    const [t] = useTranslation();
    const navigate = usePageNavigateRef();
    const { currentUser } = useAppSetting();
    const settingRoleActions = currentUser.useField("setting_role_actions");
    const { hasRoleAction } = useRoleActionFilter(settingRoleActions);
    const canUpdateUser = hasRoleAction(SettingRole.EAction.UserUpdate);
    const { mutateAsync: updateUser } = useUpdateUserInSettings(user, { interceptToast: true });
    const { mutateAsync: updateRole } = useUpdateUserRole(user, "setting", { interceptToast: true });
    const [isValidating, setIsValidating] = useState(false);
    const isAdmin = user.useField("is_admin");
    const settingRoles = user.useField("setting_role_actions") ?? [];

    const forbidden = () => navigate(ROUTES.ERROR(EHttpStatus.HTTP_403_FORBIDDEN), { replace: true });
    const save = (submit: () => Promise<unknown>, success: () => string, onForbidden?: () => void) => {
        if (isValidating || !canUpdateUser) return;
        setIsValidating(true);
        Toast.Add.promise(submit(), {
            loading: t("common.Changing..."),
            error: createApiErrorMessageHandler(onForbidden),
            success,
            finally: () => setIsValidating(false),
        });
    };
    const toggleAdmin = () =>
        save(
            () => updateUser({ is_admin: !isAdmin }),
            () => t("successes.User admin status changed successfully."),
            forbidden
        );

    const allGranted = settingRoles.includes(ROLE_ALL_GRANTED);
    const current = allGranted ? allActions : settingRoles;
    const isSelected = (action: SettingRole.TActions) => allGranted || settingRoles.includes(action);
    const fullyGranted = (actions: SettingRole.TActions[]) => actions.every(isSelected);
    const saveRoles = (actions: SettingRole.TActions[], onForbidden?: () => void) =>
        save(
            () => updateRole({ actions }),
            () => t("successes.User setting roles updated successfully."),
            onForbidden
        );

    const toggleAction = (action: SettingRole.EAction, category: SettingRole.EAction[]) => {
        const read = category.find((item) => item.endsWith("_read"));
        if (isSelected(action)) {
            const next = current.filter((item) =>
                action === read ? !category.includes(Utils.String.convertSafeEnum(SettingRole.EAction, item)) : item !== action
            );
            saveRoles(next, forbidden);
        } else {
            saveRoles([...new Set([...current, action, ...(read ? [read] : [])])], forbidden);
        }
    };

    const toggleAll = () => saveRoles(allGranted ? [] : allActions);

    const toggleCategory = (actions: SettingRole.TActions[]) => {
        saveRoles(fullyGranted(actions) ? current.filter((item) => !actions.includes(item)) : [...new Set([...current, ...actions])]);
    };

    const toggleActionType = (actions: SettingRole.TActions[], type: string) => {
        let next: SettingRole.TActions[];
        if (fullyGranted(actions)) {
            next = current.filter((item) => !actions.includes(item));
            if (type === "read") {
                const dependent = new Set([...ACTION_TYPE_MAP.create, ...ACTION_TYPE_MAP.update, ...ACTION_TYPE_MAP.delete]);
                next = next.filter((item) => !dependent.has(Utils.String.convertSafeEnum(SettingRole.EAction, item)));
            }
        } else {
            next = [...new Set([...current, ...actions, ...(type === "read" ? [] : ACTION_TYPE_MAP.read)])];
        }
        save(
            () => updateRole({ actions: next }),
            () => t("successes.Role updated successfully.")
        );
    };

    const getTooltipText = () => {
        if (!isAdmin) {
            return t("settings.Enable admin first");
        }
        if (allGranted) {
            return t("settings.Full Admin");
        }
        if (settingRoles && settingRoles.length > 0) {
            return t("settings.Partial Admin ({{count}} permissions)", { count: settingRoles.length });
        }
        return t("settings.No Admin permissions");
    };

    if (fullAccessEmails.includes(user.email)) {
        return (
            <Flex justify="center" w="full">
                <Tooltip.Root>
                    <Tooltip.Trigger asChild>
                        <IconComponent icon="shield-check" size="5" />
                    </Tooltip.Trigger>
                    <Tooltip.Content side="bottom" align="center">
                        {t("settings.Full access")}
                    </Tooltip.Content>
                </Tooltip.Root>
            </Flex>
        );
    }

    return (
        <Flex justify="center" items="center" w="full" gap="1">
            <Checkbox checked={!!isAdmin} onClick={toggleAdmin} disabled={isValidating || !canUpdateUser} />
            {isAdmin && (
                <Popover.Root>
                    <Popover.Trigger asChild>
                        <Button
                            variant="ghost"
                            size="icon-sm"
                            title={getTooltipText()}
                            titleAlign="center"
                            titleSide="bottom"
                            disabled={!canUpdateUser}
                        >
                            <IconComponent icon="settings" size="4" />
                        </Button>
                    </Popover.Trigger>
                    <Popover.Content className="w-96" align="start" side="left">
                        <Box p="2">
                            <Flex justify="between" items="center" mb="3">
                                <Box weight="bold">{t("settings.Admin permissions")}</Box>
                                <Checkbox
                                    checked={allGranted}
                                    onClick={toggleAll}
                                    disabled={isValidating || !canUpdateUser}
                                    label={<Box textSize="xs">{t("settings.Toggle all")}</Box>}
                                />
                            </Flex>

                            <Box mb="3">
                                <Flex items="center" justify="between" mb="2.5">
                                    <Box textSize="sm" weight="semibold" className="text-gray-500">
                                        {t("settings.All")}
                                    </Box>
                                </Flex>
                                <Flex wrap gap="3">
                                    {Object.entries(ACTION_TYPE_MAP).map(([type, actions]) => (
                                        <Checkbox
                                            key={type}
                                            checked={fullyGranted(actions)}
                                            onClick={() => toggleActionType(actions, type)}
                                            disabled={isValidating || !canUpdateUser}
                                            label={t(`role.action_types.${type}`)}
                                        />
                                    ))}
                                </Flex>
                            </Box>

                            <Box>
                                {Object.entries(SettingRole.CATEGORIZED_MAP).map(([category, categoryActions]) => (
                                    <Box key={category} mb="3">
                                        <Flex items="center" justify="between" mb="2.5">
                                            <Box textSize="sm" weight="semibold" className="text-gray-500">
                                                {t(`role.setting_categories.${new Utils.String.Case(category).toSnake()}`)}
                                            </Box>
                                            <Checkbox
                                                checked={fullyGranted(categoryActions)}
                                                onClick={() => toggleCategory(categoryActions)}
                                                disabled={isValidating || !canUpdateUser}
                                                label={<Box textSize="xs">{t("settings.Toggle all")}</Box>}
                                            />
                                        </Flex>
                                        <Flex wrap gap="3">
                                            {categoryActions.map((action) => {
                                                return (
                                                    <Checkbox
                                                        key={action}
                                                        checked={isSelected(action)}
                                                        onClick={() => toggleAction(action, categoryActions)}
                                                        disabled={isValidating || !canUpdateUser}
                                                        label={t(`role.setting.${action}`)}
                                                    />
                                                );
                                            })}
                                        </Flex>
                                    </Box>
                                ))}
                            </Box>
                        </Box>
                    </Popover.Content>
                </Popover.Root>
            )}
        </Flex>
    );
}

export default UserSettingRole;
