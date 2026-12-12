import Button from "@/components/base/Button";
import IconComponent from "@/components/base/IconComponent";
import useGetUnreadCardSummaries from "@/controllers/api/board/useGetUnreadCardSummaries";
import { usePageNavigateRef } from "@/core/hooks/usePageNavigate";
import { ROUTES } from "@/core/routing/constants";
import { useTranslation } from "react-i18next";
import { formatDateDistance, formatDateTime } from "@/core/utils/LocaleFormat";
import { cn } from "@/core/utils/ComponentUtils";

export default function BoardChangesSidebar({ projectUID, onNavigate }: { projectUID: string; onNavigate?: () => void }) {
    const [t, i18n] = useTranslation();
    const navigate = usePageNavigateRef();
    const { data, isFetching, isError, refetch, more } = useGetUnreadCardSummaries(projectUID);
    const visibleCards = data?.items ?? [];

    return (
        <section aria-label={t("dashboard.Changes")} className="flex h-full flex-col overflow-hidden">
            <header className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 px-3.5 py-2.5">
                <div className="flex min-w-0 items-center gap-2">
                    <h2 className="truncate text-[13px] font-semibold tracking-tight text-foreground">{t("dashboard.Changes")}</h2>
                    {visibleCards.length > 0 && (
                        <span className="inline-flex items-center rounded-full bg-primary/15 px-1.5 py-0.5 text-[11px] font-semibold text-primary">
                            {visibleCards.length}
                        </span>
                    )}
                </div>
                <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    className="h-7 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
                    disabled={isFetching}
                    onClick={() => void refetch()}
                >
                    <IconComponent icon="refresh-cw" size="3.5" className={cn(isFetching && "animate-spin")} />
                    <span>{t("dashboard.Refresh")}</span>
                </Button>
            </header>

            <div className="min-h-0 flex-1 overflow-y-auto p-2.5">
                {isError ? (
                    <div role="alert" className="rounded-xl border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive">
                        {t("dashboard.Change count unavailable")}
                    </div>
                ) : isFetching && !visibleCards.length ? (
                    <div role="status" className="space-y-2">
                        <p className="px-1 text-xs text-muted-foreground">{t("dashboard.Loading changes")}</p>
                        {[0, 1, 2].map((index) => (
                            <div key={index} className="space-y-2 rounded-xl border border-border/60 bg-card/50 p-3">
                                <div className="flex items-center justify-between gap-2">
                                    <div className="h-4 w-20 animate-pulse rounded bg-muted/80" />
                                    <div className="h-3 w-12 animate-pulse rounded bg-muted/60" />
                                </div>
                                <div className="h-4 w-full animate-pulse rounded bg-muted/70" />
                            </div>
                        ))}
                    </div>
                ) : !visibleCards.length ? (
                    <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-border/70 bg-card/30 px-4 py-10 text-center">
                        <IconComponent icon="check-circle-2" size="6" className="mb-2 text-muted-foreground/60" />
                        <p className="text-xs text-muted-foreground">{t("dashboard.No unread changes")}</p>
                    </div>
                ) : (
                    <div className="space-y-2">
                        {visibleCards.map((card) => {
                            const isComment = card.latest_change.target_type === "comment";
                            const countText =
                                card.unread_change_count_status === "exact" &&
                                card.unread_change_count !== null &&
                                Number.isSafeInteger(card.unread_change_count) &&
                                card.unread_change_count >= 0
                                    ? t("dashboard.Unread change count", { count: card.unread_change_count })
                                    : card.unread_change_count_status === "manual_unread"
                                      ? t("dashboard.Marked unread")
                                      : t("dashboard.Change count unavailable");

                            return (
                                <button
                                    key={card.uid}
                                    type="button"
                                    className="group flex w-full flex-col gap-2 rounded-xl border border-border/70 bg-card/75 p-3 text-left transition-colors hover:border-primary/40 hover:bg-card focus-visible:outline-primary"
                                    onClick={() => {
                                        navigate(ROUTES.BOARD.CARD(projectUID, card.uid));
                                        onNavigate?.();
                                    }}
                                >
                                    <div className="flex w-full items-center justify-between gap-2">
                                        <div className="flex min-w-0 items-center gap-1.5">
                                            <span className="size-1.5 shrink-0 rounded-full bg-primary" aria-hidden="true" />
                                            <span
                                                className={cn(
                                                    "inline-flex shrink-0 items-center rounded-md border px-1.5 py-0.5 text-[10px] font-medium",
                                                    isComment
                                                        ? "border-primary/30 bg-primary/10 text-primary"
                                                        : "border-border/70 bg-muted/60 text-muted-foreground"
                                                )}
                                            >
                                                {isComment ? t("dashboard.Comment change") : t("dashboard.Card change")}
                                            </span>
                                            <span
                                                className="truncate text-[11px] font-medium text-muted-foreground"
                                                data-unread-change-count
                                            >
                                                {countText}
                                            </span>
                                        </div>
                                        {card.latest_change.at && (
                                            <time
                                                dateTime={card.latest_change.at}
                                                title={formatDateTime(new Date(card.latest_change.at), i18n.language)}
                                                className="shrink-0 text-[11px] text-muted-foreground/80"
                                            >
                                                {formatDateDistance(new Date(card.latest_change.at), i18n.language)}
                                            </time>
                                        )}
                                    </div>
                                    <span className="line-clamp-2 w-full break-words text-[13px] font-medium leading-snug text-foreground transition-colors group-hover:text-primary">
                                        {card.title}
                                    </span>
                                </button>
                            );
                        })}
                    </div>
                )}
                {data?.next_cursor && (
                    <div className="mt-2.5 flex justify-center">
                        <Button type="button" size="sm" variant="outline" className="w-full" disabled={isFetching} onClick={more}>
                            {t("common.More")}
                        </Button>
                    </div>
                )}
            </div>
        </section>
    );
}
