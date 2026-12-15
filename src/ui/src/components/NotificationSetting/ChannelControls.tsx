import Box from "@/components/base/Box";
import Button from "@/components/base/Button";
import Flex from "@/components/base/Flex";
import IconComponent from "@/components/base/IconComponent";
import Popover from "@/components/base/Popover";
import Toast from "@/components/base/Toast";
import NotificationSettingChannelSwitch from "@/components/NotificationSetting/Switch";
import { IBaseNotificationSettingPopoverProps } from "@/components/NotificationSetting/types";
import { DISABLE_DRAGGING_ATTR } from "@/constants";
import { createApiErrorMessageHandler } from "@/core/helpers/setupApiErrorHandler";
import { ENotificationChannel } from "@/core/models/types/notification.type";
import { useTranslation } from "react-i18next";

interface IChannelControlsProps extends IBaseNotificationSettingPopoverProps {
    hasSubscription: (channel: ENotificationChannel) => boolean;
    update: (channel: ENotificationChannel, isUnsubscribed: boolean) => Promise<unknown>;
    inactiveBell?: boolean;
    children?: React.ReactNode;
}

const channels = Object.values(ENotificationChannel);

export default function ChannelControls({
    modal,
    triggerProps,
    iconProps,
    showTriggerText,
    onlyFlex,
    onlyPopover,
    hasSubscription,
    update,
    inactiveBell,
    children,
}: IChannelControlsProps) {
    const [t] = useTranslation();
    const switches =
        onlyPopover && !onlyFlex && children
            ? null
            : channels.map((channel) => {
                  const subscribed = hasSubscription(channel);
                  return (
                      <NotificationSettingChannelSwitch
                          key={channel}
                          channel={channel}
                          hasSubscription={subscribed}
                          toggle={(done) => {
                              Toast.Add.promise(update(channel, subscribed), {
                                  loading: t("common.Updating..."),
                                  error: createApiErrorMessageHandler(),
                                  success: () => t("successes.Notification settings updated successfully."),
                                  finally: done,
                              });
                          }}
                      />
                  );
              });

    return (
        <>
            {(onlyFlex || !onlyPopover) && (
                <Box items="center" gap="2" wrap display={onlyFlex ? "flex" : { initial: "hidden", sm: "flex" }}>
                    {switches}
                </Box>
            )}
            {!onlyFlex && (
                <Box display={onlyPopover ? "block" : { sm: "hidden" }}>
                    <Popover.Root modal={modal}>
                        <Popover.Trigger asChild>
                            <Button {...triggerProps}>
                                <IconComponent icon={inactiveBell ? "bell" : "bell-ring"} {...iconProps} />
                                {showTriggerText && t("notification.settings.Notification settings")}
                            </Button>
                        </Popover.Trigger>
                        <Popover.Content className="w-auto p-3" {...{ [DISABLE_DRAGGING_ATTR]: "" }}>
                            <Flex direction="col" gap="2.5">
                                {children ?? switches}
                            </Flex>
                        </Popover.Content>
                    </Popover.Root>
                </Box>
            )}
        </>
    );
}
