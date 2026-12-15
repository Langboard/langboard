import Button from "@/components/base/Button";
import Checkbox from "@/components/base/Checkbox";
import Flex from "@/components/base/Flex";
import Toast from "@/components/base/Toast";
import Box from "@/components/base/Box";
import Popover from "@/components/base/Popover";
import Tooltip from "@/components/base/Tooltip";
import IconComponent from "@/components/base/IconComponent";
import useUpdateUserRole from "@/controllers/api/settings/users/useUpdateUserRole";
import { createApiErrorMessageHandler } from "@/core/helpers/setupApiErrorHandler";
import { usePageNavigateRef } from "@/core/hooks/usePageNavigate";
import useRoleActionFilter from "@/core/hooks/useRoleActionFilter";
import { useAppSetting } from "@/core/providers/AppSettingProvider";
import { User } from "@/core/models";
import { ApiKeyRole, McpRole, SettingRole } from "@/core/models/roles";
import { ROLE_ALL_GRANTED } from "@/core/models/roles/base";
import { ROUTES } from "@/core/routing/constants";
import { EHttpStatus } from "@langboard/core/enums";
import { useState } from "react";
import { useTranslation } from "react-i18next";

const accessRoles = {
    api_key: { actions: Object.values(ApiKeyRole.EAction), read: ApiKeyRole.EAction.Read, icon: "key" },
    mcp: { actions: Object.values(McpRole.EAction), read: McpRole.EAction.Read, icon: "wrench" },
} as const;

function UserAccessRole({ user, role }: { user: User.TModel; role: keyof typeof accessRoles }) {
    const [t] = useTranslation();
    const navigate = usePageNavigateRef();
    const { currentUser } = useAppSetting();
    const settingRoleActions = currentUser.useField("setting_role_actions");
    const { hasRoleAction } = useRoleActionFilter(settingRoleActions);
    const canUpdateUser = hasRoleAction(SettingRole.EAction.UserUpdate);
    const { mutateAsync: updateRole } = useUpdateUserRole(user, role, { interceptToast: true });
    const [isValidating, setIsValidating] = useState(false);
    const roles: string[] = user.useField(`${role}_role_actions`) ?? [];
    const isAdmin = user.useField("is_admin");
    const { actions: allActions, read, icon } = accessRoles[role];
    const label = role === "api_key" ? t("settings.API key permissions") : t("settings.MCP permissions");
    const allGranted = roles.includes(ROLE_ALL_GRANTED);

    const save = (actions: string[], onForbidden?: () => void) => {
        if (isValidating || isAdmin || !canUpdateUser) return;
        setIsValidating(true);
        Toast.Add.promise(updateRole({ actions }), {
            loading: t("common.Changing..."),
            error: createApiErrorMessageHandler(onForbidden),
            success: () => t("successes.Role updated successfully."),
            finally: () => setIsValidating(false),
        });
    };

    const toggleAction = (action: ApiKeyRole.EAction | McpRole.EAction) => {
        const current = allGranted ? allActions : roles;
        const next = current.includes(action)
            ? action === read
                ? []
                : current.filter((item) => item !== action)
            : [...new Set([...current, action, read])];
        save(next, () => navigate(ROUTES.ERROR(EHttpStatus.HTTP_403_FORBIDDEN), { replace: true }));
    };

    const getTooltipText = () => {
        if (allGranted) return t("settings.Full access");
        if (roles.length) return t("settings.Partial access ({{count}} permissions)", { count: roles.length });
        return t("settings.No Permissions");
    };

    if (isAdmin) {
        return (
            <Flex justify="center" items="center" w="full">
                <Tooltip.Root>
                    <Tooltip.Trigger asChild>
                        <IconComponent icon={icon} size="4" className="text-gray-400" />
                    </Tooltip.Trigger>
                    <Tooltip.Content side="bottom" align="center">
                        {t("settings.Full access")}
                    </Tooltip.Content>
                </Tooltip.Root>
            </Flex>
        );
    }

    return (
        <Popover.Root>
            <Popover.Trigger asChild>
                <Button
                    aria-label={label}
                    variant="ghost"
                    size="icon-sm"
                    title={getTooltipText()}
                    titleAlign="center"
                    titleSide="bottom"
                    disabled={!canUpdateUser}
                >
                    <IconComponent icon={icon} size="4" />
                </Button>
            </Popover.Trigger>
            <Popover.Content className="w-96" align="start" side="left">
                <Box p="2">
                    <Flex justify="between" items="center" mb="3">
                        <Box weight="bold">{label}</Box>
                        <Checkbox
                            checked={allGranted}
                            onClick={() => save(allGranted ? [] : allActions)}
                            disabled={isValidating || isAdmin || !canUpdateUser}
                            label={<Box textSize="xs">{t("settings.Toggle all")}</Box>}
                        />
                    </Flex>

                    <Box>
                        <Flex wrap gap="3">
                            {allActions.map((action) => (
                                <Checkbox
                                    key={action}
                                    checked={allGranted || roles.includes(action)}
                                    onClick={() => toggleAction(action)}
                                    disabled={isValidating || isAdmin || !canUpdateUser}
                                    label={t(`role.${role}.${action}`)}
                                />
                            ))}
                        </Flex>
                    </Box>
                </Box>
            </Popover.Content>
        </Popover.Root>
    );
}

export default UserAccessRole;
