import ChannelControls from "./ChannelControls";
import { IBaseNotificationSettingPopoverProps } from "@/components/NotificationSetting/types";
import useToggleAllScopedNotificationSettings from "@/controllers/api/notification/settings/useToggleAllScopedNotificationSettings";
import { AuthUser } from "@/core/models";
import {
    ALL_NOTIFICATION_TYPES,
    ENotificationScope,
    FLAT_NOTIFICATION_TYPE_MAP,
    TNotificationSpecificType,
} from "@/core/models/types/notification.type";
import { memo } from "react";

export interface IAllScopedSwitchListProps extends IBaseNotificationSettingPopoverProps {
    currentUser: AuthUser.TModel;
    type?: TNotificationSpecificType;
}

const AllScopedPopover = memo(({ currentUser, type, ...props }: IAllScopedSwitchListProps) => {
    const unsubs = currentUser.useField("notification_unsubs")?.[ENotificationScope.All];
    const { mutateAsync } = useToggleAllScopedNotificationSettings(currentUser, type, { interceptToast: true });
    const types = type ? FLAT_NOTIFICATION_TYPE_MAP[type] : ALL_NOTIFICATION_TYPES;
    return (
        <ChannelControls
            {...props}
            key={`${currentUser.uid}:${type}`}
            hasSubscription={(channel) => !types.some((kind) => unsubs?.[kind]?.[channel])}
            update={(channel, is_unsubscribed) => mutateAsync({ channel, is_unsubscribed })}
        />
    );
});

export default AllScopedPopover;
