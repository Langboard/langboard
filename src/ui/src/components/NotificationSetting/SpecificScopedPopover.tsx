import CardActivitySettings, { type TCardActivityMode } from "./CardActivitySettings";
import ChannelControls from "./ChannelControls";
import { TSpecificScopedPopoverProps } from "@/components/NotificationSetting/types";
import useToggleSpecificScopedNotificationSettings from "@/controllers/api/notification/settings/useToggleSpecificScopedNotificationSettings";
import { api } from "@/core/helpers/Api";
import { ENotificationScope } from "@/core/models/types/notification.type";
import { cn } from "@/core/utils/ComponentUtils";
import { Routing } from "@langboard/core/constants";
import { Utils } from "@langboard/core/utils";
import { memo, useEffect, useState } from "react";

const SpecificScopedPopover = memo(({ type, form, currentUser, specificUID, triggerProps, ...props }: TSpecificScopedPopoverProps) => {
    const { mutateAsync } = useToggleSpecificScopedNotificationSettings(type, currentUser, { interceptToast: true });
    const unsubscriptions = currentUser.useField("notification_unsubs");
    const [cardActivityMode, setCardActivityMode] = useState<TCardActivityMode>("ignore");

    useEffect(() => {
        if (type !== "card") return;
        const controller = new AbortController();
        const url = `${Utils.String.format(Routing.API.NOTIFICATION.SETTINGS.CARD, { uid: form.project_uid, card_uid: specificUID })}/activity`;
        api.get<{ mode?: TCardActivityMode }>(url, { signal: controller.signal, env: { interceptToast: true } as never })
            .then(({ data }) => {
                if (!controller.signal.aborted && (data.mode === "ignore" || data.mode === "comments" || data.mode === "comments_and_moves")) {
                    setCardActivityMode(data.mode);
                }
            })
            .catch(() => {});
        return () => controller.abort();
    }, [type, form.project_uid, specificUID]);

    const isCardBellActive = type === "card" && cardActivityMode !== "ignore";
    const specific = Object.values(unsubscriptions?.[ENotificationScope.Specific] ?? {});
    return (
        <ChannelControls
            {...props}
            key={`${currentUser.uid}:${type}:${specificUID}`}
            inactiveBell={type === "card" && !isCardBellActive}
            triggerProps={{
                ...triggerProps,
                className: cn(
                    triggerProps?.className,
                    type === "card" && (isCardBellActive ? "text-primary hover:text-primary" : "text-muted-foreground hover:text-foreground")
                ),
            }}
            hasSubscription={(channel) => !specific.some((settings) => settings?.[channel]?.includes(specificUID))}
            update={(channel, is_unsubscribed) => mutateAsync({ ...form, channel, is_unsubscribed })}
        >
            {type === "card" ? (
                <CardActivitySettings projectUID={form.project_uid} cardUID={specificUID} compact onModeChange={setCardActivityMode} />
            ) : null}
        </ChannelControls>
    );
});

export default SpecificScopedPopover;
