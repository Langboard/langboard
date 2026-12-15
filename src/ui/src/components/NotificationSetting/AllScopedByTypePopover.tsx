import ChannelControls from "./ChannelControls";
import { IBaseNotificationSettingPopoverProps } from "@/components/NotificationSetting/types";
import useToggleAllByTypeNotificationSettings from "@/controllers/api/notification/settings/useToggleAllScopedByTypeNotificationSettings";
import { AuthUser } from "@/core/models";
import { ENotificationScope, TNotificationType } from "@/core/models/types/notification.type";
import { memo } from "react";

export interface IAllScopedByTypeSwitchListProps extends IBaseNotificationSettingPopoverProps {
    type: TNotificationType;
    currentUser: AuthUser.TModel;
}

const AllScopedByTypePopover = memo(({ currentUser, type, ...props }: IAllScopedByTypeSwitchListProps) => {
    const unsubs = currentUser.useField("notification_unsubs")?.[ENotificationScope.All];
    const { mutateAsync } = useToggleAllByTypeNotificationSettings(currentUser, { interceptToast: true });
    return (
        <ChannelControls
            {...props}
            key={`${currentUser.uid}:${type}`}
            hasSubscription={(channel) => !unsubs?.[type]?.[channel]}
            update={(channel, is_unsubscribed) => mutateAsync({ type, channel, is_unsubscribed })}
        />
    );
});

export default AllScopedByTypePopover;
