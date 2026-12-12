import Box from "@/components/base/Box";
import Button from "@/components/base/Button";
import IconComponent from "@/components/base/IconComponent";
import Label from "@/components/base/Label";
import Popover from "@/components/base/Popover";
import ScrollArea from "@/components/base/ScrollArea";
import Switch from "@/components/base/Switch";
import Toast from "@/components/base/Toast";
import DateDistance from "@/components/DateDistance";
import ReminderSnoozeMenu from "@/components/NotificationSetting/ReminderSnoozeMenu";
import { getNotificationRoute } from "@/controllers/api/notification/getNotificationRoute";
import useNotificationCommand from "@/controllers/api/notification/useNotificationCommand";
import {
    getInboxActivity,
    getInboxRows,
    INotificationInboxThread,
    notificationInboxKey,
    notificationThreadKey,
    useNotificationInbox,
    useObservedInboxCommand,
    useSnoozeReminder,
} from "@/controllers/api/notification/useNotificationInbox";
import useUserNotificationMutatedHandlers from "@/controllers/socket/user/useUserNotificationMutatedHandlers";
import useUserNotifiedHandlers from "@/controllers/socket/user/useUserNotifiedHandlers";
import { usePageNavigateRef } from "@/core/hooks/usePageNavigate";
import useSwitchSocketHandlers from "@/core/hooks/useSwitchSocketHandlers";
import { AuthUser } from "@/core/models";
import { useSocket } from "@/core/providers/SocketProvider";
import { ROUTES } from "@/core/routing/constants";
import useAuthStore from "@/core/stores/AuthStore";
import { useQueryClient } from "@tanstack/react-query";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useNotificationNavigation } from "./useNotificationNavigation";

interface IHeaderUserNotificationProps {
    currentUser: AuthUser.TModel;
}

const HeaderUserNotification = memo(({ currentUser }: IHeaderUserNotificationProps) => {
    const [t] = useTranslation();
    const socket = useSocket();
    const queryClient = useQueryClient();
    const [unreadOnly, setUnreadOnly] = useState(true);
    const [isOpened, setIsOpened] = useState(false);
    const [opening, setOpening] = useState(false);
    const [openError, setOpenError] = useState(false);
    const pendingNotice = useRef<string | undefined>(undefined);
    const inbox = useNotificationInbox({ unread_only: unreadOnly });
    const command = useObservedInboxCommand();
    const snooze = useSnoozeReminder();
    const deleteCommand = useNotificationCommand();
    const unreadCount = inbox.data?.pages[0]?.unread_count ?? 0;
    const rows = getInboxRows(inbox.data?.pages);
    const visibleUnread = [...new Set(rows.flatMap((row) => row.observed_unread_event_uids))];
    const busy = opening || command.isPending || deleteCommand.isPending || snooze.isPending;
    const refresh = useCallback(() => {
        void queryClient.invalidateQueries({ queryKey: notificationInboxKey(currentUser.uid) });
    }, [currentUser.uid, queryClient]);

    const handlers = useMemo(
        () => [
            useUserNotifiedHandlers({
                currentUser,
                callback: ({ notification }) => {
                    if (typeof notification?.uid === "string") pendingNotice.current = notification.uid;
                    refresh();
                },
            }),
            useUserNotificationMutatedHandlers({ currentUser, callback: refresh }),
        ],
        [currentUser, refresh]
    );
    useSwitchSocketHandlers({ socket, handlers });
    useEffect(() => {
        const uid = pendingNotice.current;
        if (uid && inbox.data?.pages.some((page) => page.threads.some((row) => row.observed_unread_event_uids.includes(uid)))) {
            pendingNotice.current = undefined;
            if (!isOpened) Toast.Add.info(t("notification.You have a new notification."));
        }
    }, [inbox.data, isOpened, t]);
    useEffect(() => {
        const eventKey = `user-notification-refresh-${currentUser.uid}`;
        socket.on({ event: "open", eventKey, callback: refresh });
        return () => socket.off({ event: "open", eventKey, callback: refresh });
    }, [currentUser.uid, refresh, socket]);

    const closeNotifications = useCallback(() => setIsOpened(false), []);
    const navigate = usePageNavigateRef();
    const { closeThenNavigate, onCloseAutoFocus } = useNotificationNavigation(closeNotifications, navigate);
    const openRow = async (row: INotificationInboxThread) => {
        setOpening(true);
        setOpenError(false);
        const identityVersion = useAuthStore.getState().getIdentityVersion();
        try {
            const route =
                row.project_uid && row.card_uid
                    ? ROUTES.BOARD.CARD(row.project_uid, row.card_uid)
                    : (await getInboxActivity([row.latest_event_uid])).map(getNotificationRoute)[0];
            if (identityVersion !== useAuthStore.getState().getIdentityVersion()) return;
            if (!route) {
                setOpenError(true);
                return;
            }
            if (row.observed_unread_event_uids.length) {
                await command.mutateAsync({ action: "read", event_uids: row.observed_unread_event_uids });
            }
            if (identityVersion === useAuthStore.getState().getIdentityVersion()) closeThenNavigate(route);
        } catch {
            setOpenError(true);
        } finally {
            setOpening(false);
        }
    };

    return (
        <Popover.Root
            modal
            open={isOpened}
            onOpenChange={(open) => {
                setIsOpened(open);
                setOpenError(false);
                command.reset();
                snooze.reset();
            }}
        >
            <Popover.Trigger asChild>
                <Button
                    variant="ghost"
                    className="relative p-2"
                    data-notification-surface="trigger"
                    aria-label={t("notification.Notifications")}
                    title={t(unreadCount ? "notification.{count} notifications received" : "notification.Notifications", { count: unreadCount })}
                >
                    <IconComponent icon="bell" />
                    {unreadCount > 0 && (
                        <Box
                            position="absolute"
                            top="0"
                            right="0"
                            px="0.5"
                            rounded="sm"
                            textSize="xs"
                            className="bg-destructive text-destructive-foreground"
                        >
                            {unreadCount > 99 ? "99+" : unreadCount}
                        </Box>
                    )}
                </Button>
            </Popover.Trigger>
            <Popover.Content
                data-notification-surface="content"
                onCloseAutoFocus={onCloseAutoFocus}
                className="min-w-[min(24rem,calc(100vw-1rem))] max-w-[min(24rem,calc(100vw-1rem))] overflow-hidden rounded-2xl border border-border/80 bg-popover p-0 shadow-xl"
            >
                <div className="flex items-center justify-between gap-2 border-b border-border/70 bg-card/70 px-4 py-3">
                    <div className="flex items-center gap-2">
                        <span className="flex size-7 items-center justify-center rounded-lg border border-primary/25 bg-primary/10 text-primary">
                            <IconComponent icon="bell" size="3.5" />
                        </span>
                        <span className="whitespace-nowrap text-sm font-semibold tracking-tight text-foreground">
                            {t("notification.Notifications")}
                        </span>
                        {unreadCount > 0 && (
                            <span className="inline-flex items-center rounded-full bg-primary/15 px-2 py-0.5 text-[11px] font-semibold tabular-nums text-primary">
                                {unreadCount > 99 ? "99+" : unreadCount}
                            </span>
                        )}
                    </div>
                    <div className="ml-auto flex items-center gap-2">
                        <Label display="inline-flex" cursor="pointer" items="center" gap="1.5" textSize="xs" className="text-muted-foreground">
                            <Switch checked={unreadOnly} onCheckedChange={setUnreadOnly} />
                            <span>{t("notification.Only show unread")}</span>
                        </Label>
                        {visibleUnread.length > 0 && (
                            <Button
                                variant="ghost"
                                size="icon-sm"
                                className="size-7 text-muted-foreground hover:text-foreground"
                                disabled={busy}
                                title={t("notification.inbox.readVisible")}
                                onClick={() => command.mutate({ action: "read", event_uids: visibleUnread })}
                            >
                                <IconComponent icon="check-check" size="4" />
                            </Button>
                        )}
                    </div>
                </div>
                {(openError || command.isError) && (
                    <p role="alert" className="border-b border-destructive/25 bg-destructive/10 px-4 py-2 text-xs text-destructive">
                        {t("notification.inbox.changeError")}
                    </p>
                )}
                {snooze.isError && (
                    <p role="alert" className="border-b border-destructive/25 bg-destructive/10 px-4 py-2 text-xs text-destructive">
                        {t("notification.inbox.snoozeError")}
                    </p>
                )}
                <ScrollArea.Root className="h-[min(theme(spacing.96),calc(100vh_-_theme(spacing.16)_-_theme(spacing.28)))]" mutable={rows.length}>
                    {inbox.isPending && (
                        <div role="status" className="space-y-2 p-3">
                            <p className="px-1 text-xs text-muted-foreground">{t("notification.inbox.loading")}</p>
                            {[0, 1, 2].map((idx) => (
                                <div key={idx} className="space-y-2 rounded-xl border border-border/60 bg-card/50 p-3">
                                    <div className="h-3.5 w-3/4 animate-pulse rounded bg-muted/80" />
                                    <div className="h-3 w-1/2 animate-pulse rounded bg-muted/60" />
                                </div>
                            ))}
                        </div>
                    )}
                    {inbox.isError && (
                        <div role="alert" className="flex items-center justify-between gap-2 p-4 text-xs text-destructive">
                            <span>{t("notification.inbox.loadError")}</span>
                            <Button size="sm" variant="outline" onClick={() => void inbox.refetch()}>
                                {t("notification.inbox.retry")}
                            </Button>
                        </div>
                    )}
                    {!inbox.isPending && !inbox.isError && rows.length === 0 && (
                        <div className="flex h-full min-h-60 flex-col items-center justify-center px-6 py-10 text-center">
                            <div className="mb-3 flex size-12 items-center justify-center rounded-2xl border border-border/70 bg-muted/50 text-muted-foreground">
                                <IconComponent icon="bell-off" size="5" />
                            </div>
                            <p className="text-sm font-semibold text-foreground">{t("notification.No notifications received.")}</p>
                            <p className="mt-1 text-xs text-muted-foreground">
                                {unreadOnly
                                    ? t("notification.All unread notifications are cleared.")
                                    : t("notification.Mentions, assignments, and card activity will appear here.")}
                            </p>
                        </div>
                    )}
                    {rows.length > 0 && (
                        <ul className="space-y-1.5 p-2.5">
                            {rows.map((row) => {
                                const reason = t(`notification.inbox.reason.${row.latest_event_type}`);
                                const reminderUID =
                                    row.snoozable_reminder_event_uid ??
                                    (row.latest_event_type === "card_reminder" || reason === t("notification.inbox.reason.card_reminder")
                                        ? row.latest_event_uid
                                        : null);
                                const isUnread = row.unread_events > 0;
                                return (
                                    <li
                                        key={notificationThreadKey(row)}
                                        className={`group flex items-start gap-2 rounded-xl border p-2.5 transition-colors ${
                                            isUnread
                                                ? "border-primary/30 bg-primary/5 hover:border-primary/50 hover:bg-primary/10"
                                                : "border-border/60 bg-card/50 hover:border-border hover:bg-card"
                                        }`}
                                    >
                                        <span
                                            aria-hidden="true"
                                            className={`mt-1.5 size-2 shrink-0 rounded-full ${isUnread ? "bg-primary" : "bg-muted-foreground/30"}`}
                                        />
                                        <Button
                                            variant="ghost"
                                            disabled={busy}
                                            className="h-auto min-w-0 flex-1 justify-start whitespace-normal p-0 text-left hover:bg-transparent"
                                            onClick={() => void openRow(row)}
                                        >
                                            <span className="min-w-0 space-y-1">
                                                <span className="line-clamp-2 block break-words text-[13px] font-semibold leading-snug text-foreground">
                                                    {row.card_title ?? reason}
                                                </span>
                                                <span className="flex flex-wrap items-center gap-1.5 text-[11px] text-muted-foreground">
                                                    {row.card_title && (
                                                        <span className="rounded bg-muted/80 px-1.5 py-0.5 text-[10px] font-medium text-foreground/80">
                                                            {reason}
                                                        </span>
                                                    )}
                                                    {row.unread_mention && (
                                                        <span className="rounded bg-primary/15 px-1.5 py-0.5 text-[10px] font-semibold text-primary">
                                                            {t("notification.inbox.mention")}
                                                        </span>
                                                    )}
                                                    {row.unread_events > 0 && (
                                                        <span>{t("notification.inbox.unreadCount", { count: row.unread_events })}</span>
                                                    )}
                                                    <span className="text-muted-foreground/70">·</span>
                                                    <DateDistance date={new Date(row.latest_at)} className="text-[11px] text-muted-foreground/80" />
                                                </span>
                                            </span>
                                        </Button>
                                        <div className="flex shrink-0 items-center gap-1">
                                            {reminderUID && (
                                                <ReminderSnoozeMenu
                                                    className="shrink-0 gap-1"
                                                    disabled={busy}
                                                    onSnooze={(minutes) => snooze.mutate({ uid: reminderUID, minutes })}
                                                />
                                            )}
                                            {isUnread && (
                                                <Button
                                                    variant="ghost"
                                                    size="icon-sm"
                                                    className="size-7 text-muted-foreground hover:text-foreground"
                                                    disabled={busy}
                                                    title={t("notification.Read notification")}
                                                    onClick={() => command.mutate({ action: "read", event_uids: row.observed_unread_event_uids })}
                                                >
                                                    <IconComponent icon="check" size="3.5" />
                                                </Button>
                                            )}
                                        </div>
                                    </li>
                                );
                            })}
                        </ul>
                    )}
                    {inbox.hasNextPage && (
                        <Button
                            variant="ghost"
                            size="sm"
                            className="m-2"
                            disabled={inbox.isFetching || busy}
                            onClick={() => void inbox.fetchNextPage()}
                        >
                            {t("notification.inbox.more")}
                        </Button>
                    )}
                </ScrollArea.Root>
                <div className="flex items-center gap-2 border-t p-2">
                    <Button variant="ghost" className="flex-1" onClick={() => closeThenNavigate(ROUTES.NOTIFICATION_CENTER)}>
                        {t("notification.inbox.open")}
                    </Button>
                    {rows.length > 0 && (
                        <Button
                            variant="destructive-ghost"
                            size="icon-sm"
                            disabled={busy}
                            title={t("notification.Delete all notifications")}
                            onClick={() => deleteCommand.mutate({ action: "delete_all" }, { onSuccess: refresh })}
                        >
                            <IconComponent icon="trash-2" size="4" />
                        </Button>
                    )}
                </div>
            </Popover.Content>
        </Popover.Root>
    );
});

export default HeaderUserNotification;
