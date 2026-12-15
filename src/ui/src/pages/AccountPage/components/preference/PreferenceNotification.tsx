import { useTranslation } from "react-i18next";
import Box from "@/components/base/Box";
import Flex from "@/components/base/Flex";
import { cn } from "@/core/utils/ComponentUtils";
import { useAccountSetting } from "@/core/providers/AccountSettingProvider";
import { DEEP_NOTIFICATION_TYPE_MAP, TNotificationSpecificType, TNotificationType } from "@/core/models/types/notification.type";
import NotificationSetting from "@/components/NotificationSetting";
import Checkbox from "@/components/base/Checkbox";
import Button from "@/components/base/Button";
import { api } from "@/core/helpers/Api";
import useAuthStore from "@/core/stores/AuthStore";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import SignalPersonalInbox from "@/pages/BoardPage/components/board/SignalPersonalInbox";

function PreferenceNotification() {
    const [t] = useTranslation();
    const { currentUser } = useAccountSetting();

    return (
        <Box pb="3" className="max-w-screen-sm space-y-4">
            <h4 className="mb-2 text-lg font-semibold tracking-tight">{t("notification.settings.Notification settings")}</h4>
            <SignalPersonalInbox userUID={currentUser.uid} />
            <AutomaticDeadlineReminder />
            <Box px="4" py="3" rounded="md" border>
                <PreferenceNotificationRecursive typeMap={DEEP_NOTIFICATION_TYPE_MAP} deep={0} />
            </Box>
        </Box>
    );
}

function AutomaticDeadlineReminder() {
    const [t] = useTranslation();
    const { currentUser } = useAccountSetting();
    const client = useQueryClient();
    const path = "/account/automatic-deadline-reminder";
    const queryKey = ["automatic-deadline-reminder", currentUser.uid];
    const preference = useQuery({
        queryKey,
        queryFn: async ({ signal }) => (await api.get<{ enabled: boolean }>(path, { signal })).data,
    });
    const save = useMutation({
        retry: false,
        mutationFn: async (enabled: boolean) => {
            if (currentUser.uid !== useAuthStore.getState().currentUser?.uid) throw new Error("Account session changed");
            return (await api.put<{ enabled: boolean }>(path, { enabled })).data;
        },
        onSuccess: (value) => client.setQueryData(queryKey, value),
        onError: () => client.invalidateQueries({ queryKey }),
    });

    return (
        <Box px="4" py="3" mb="3" rounded="md" border>
            <Checkbox
                label={t("notification.settings.automaticDeadlineReminder")}
                description={t("notification.settings.automaticDeadlineReminderDescription")}
                checked={preference.data?.enabled ?? false}
                disabled={!preference.isSuccess || preference.isFetching || save.isPending}
                onCheckedChange={(value) => save.mutate(value === true)}
            />
            {preference.isError && (
                <Button type="button" size="sm" variant="outline" className="mt-2" onClick={() => void preference.refetch()}>
                    {t("common.Retry")}
                </Button>
            )}
            {save.isError && (
                <p role="alert" className="mt-2 text-sm text-destructive">
                    {t("card.reminder.saveError")}
                </p>
            )}
        </Box>
    );
}

type NotificationTree = { [K in TNotificationSpecificType]?: TNotificationType[] | NotificationTree };

interface IPreferenceNotificationRecursiveProps {
    typeMap: NotificationTree;
    deep: number;
}

function PreferenceNotificationRecursive({ typeMap, deep }: IPreferenceNotificationRecursiveProps): React.JSX.Element {
    const { currentUser } = useAccountSetting();
    const [t] = useTranslation();

    const style = {
        "--deep": deep.toString(),
    } as React.CSSProperties;

    const verticalLineClassNames = cn(
        "after:absolute after:left-0 after:top-7 after:w-px after:bg-border",
        "after:h-[calc(100%_-_theme(spacing.9)_-_2px)]"
    );

    const horizontalLineClassNames = cn(
        "after:w-3 after:absolute after:-left-[calc(theme(spacing.4))]",
        "after:top-1/2 after:h-px after:-translate-y-1/2 after:bg-border",
        "last:after:-left-[calc(theme(spacing.8))] last:after:w-7"
    );

    return (
        <Flex position="relative" direction="col" gap="3" ml={deep ? "4" : undefined} style={style}>
            {(Object.keys(typeMap) as TNotificationSpecificType[]).map((typeKey) => {
                const types = typeMap[typeKey];
                if (!types) return null;
                return (
                    <Box key={typeKey} className={cn("relative", verticalLineClassNames)}>
                        <Flex
                            position="relative"
                            weight="semibold"
                            mb="2"
                            items="center"
                            justify="between"
                            h="8"
                            className={deep ? horizontalLineClassNames : ""}
                        >
                            <Box className="tracking-tight">{t(`notification.settings.typeKeyMap.${typeKey}`)}</Box>
                            <NotificationSetting.AllScopedPopover
                                currentUser={currentUser}
                                type={typeKey}
                                triggerProps={{
                                    variant: "ghost",
                                    size: "icon-sm",
                                    className: "ml-2.5 text-primary hover:text-primary",
                                }}
                                iconProps={{
                                    size: "5",
                                    strokeWidth: "3",
                                }}
                            />
                        </Flex>
                        {!Array.isArray(types) ? (
                            <PreferenceNotificationRecursive typeMap={types} deep={deep + 1} />
                        ) : (
                            <Flex direction="col" gap="2">
                                {types.map((type) => (
                                    <Flex key={type} items="center" justify="between" h="8">
                                        <Box position="relative" ml="4" textSize="sm" className={cn(horizontalLineClassNames)}>
                                            {t(`notification.settings.types.${type}`)}
                                        </Box>
                                        <NotificationSetting.AllScopedByTypePopover
                                            currentUser={currentUser}
                                            type={type}
                                            triggerProps={{
                                                variant: "ghost",
                                                size: "icon-sm",
                                                className: "ml-2.5 text-primary hover:text-primary",
                                            }}
                                            iconProps={{
                                                size: "5",
                                                strokeWidth: "3",
                                            }}
                                        />
                                    </Flex>
                                ))}
                            </Flex>
                        )}
                    </Box>
                );
            })}
        </Flex>
    );
}

export default PreferenceNotification;
