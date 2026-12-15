import { ROUTES } from "@/core/routing/constants";
import Button from "@/components/base/Button";
import Card from "@/components/base/Card";
import IconComponent from "@/components/base/IconComponent";
import Input from "@/components/base/Input";
import { InputVariants } from "@/components/base/Input";
import { api } from "@/core/helpers/Api";
import { cn } from "@/core/utils/ComponentUtils";
import { formatDateDistance, formatDateTime } from "@/core/utils/LocaleFormat";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

const statuses = ["pending", "preparing", "sending", "sent", "failed", "uncertain", "suppressed", "confirmed_sent", "closed"];
const evidence = ["not_attempted", "claimed", "smtp_accepted", "operator_confirmed", "smtp_rejected", "unknown"];

interface IDelivery {
    resources?: { kind: "board" | "card"; project_uid: string; card_uid?: string }[];
    key: string;
    source: "notification" | "project_activity" | "smtp_attempt";
    record_kind?: "smtp_attempt" | "outbox_latest";
    started_at?: string | null;
    completed_at?: string | null;
    subject?: string | null;
    outbox_key?: string | null;
    recorded_attempt_count?: number | null;
    uid: string;
    created_at: string;
    claimed_at: string | null;
    sent_at: string | null;
    status: string;
    recipient_masked: string;
    recipient?: string | null;
    trigger: string;
    template: string | null;
    safe_error_code: string | null;
    attempt_evidence: string;
}

interface IHistory {
    items: IDelivery[];
    next_cursor: string | null;
}

interface ITopicMeta {
    id: string;
    label: string;
    icon: string;
    tone: string;
}

function resolveTopic(item: IDelivery): ITopicMeta {
    const raw = `${item.trigger || ""} ${item.template || ""}`.toLowerCase();
    if (raw.includes("smtp_test") || raw.includes("test message")) {
        return { id: "smtp_test", label: "테스트 메일", icon: "flask-conical", tone: "border-sky-500/30 bg-sky-500/10 text-sky-400" };
    }
    if (item.source === "project_activity" || raw.includes("project_activity")) {
        return { id: "project_activity", label: "보드 활동 요약", icon: "activity", tone: "border-emerald-500/30 bg-emerald-500/10 text-emerald-400" };
    }
    if (raw.includes("invite")) {
        return { id: "invitation", label: "초대 메일", icon: "user-plus", tone: "border-violet-500/30 bg-violet-500/10 text-violet-400" };
    }
    if (raw.includes("password") || raw.includes("reset") || raw.includes("recover")) {
        return { id: "recovery", label: "비밀번호 복구", icon: "key-round", tone: "border-amber-500/30 bg-amber-500/10 text-amber-400" };
    }
    if (raw.includes("activate") || raw.includes("verify") || raw.includes("signup") || raw.includes("register")) {
        return { id: "signup", label: "가입 · 인증", icon: "shield-check", tone: "border-cyan-500/30 bg-cyan-500/10 text-cyan-400" };
    }
    if (item.source === "notification" || raw.includes("mention") || raw.includes("comment") || raw.includes("card") || raw.includes("assign")) {
        return { id: "notification", label: "카드 · 멘션 알림", icon: "bell", tone: "border-primary/30 bg-primary/10 text-primary" };
    }
    return {
        id: item.trigger || "other",
        label: item.template || item.trigger || "기타 발송",
        icon: "mail",
        tone: "border-border/70 bg-muted/60 text-muted-foreground",
    };
}

function statusPillTone(value: string) {
    if (value === "sent" || value === "confirmed_sent") return "border-emerald-500/30 bg-emerald-500/10 text-emerald-400";
    if (value === "failed") return "border-rose-500/30 bg-rose-500/10 text-rose-400";
    if (value === "pending" || value === "preparing" || value === "sending") return "border-amber-500/30 bg-amber-500/10 text-amber-400";
    return "border-border/70 bg-muted/60 text-muted-foreground";
}

export default function MailDeliveryHistory({ isCurrent, onPermissionDenied }: { isCurrent: () => boolean; onPermissionDenied: () => void }) {
    const [t, i18n] = useTranslation();
    const [view, setView] = useState("attempts");
    const [groupByTopic, setGroupByTopic] = useState(true);
    const [status, setStatus] = useState("");
    const [from, setFrom] = useState("");
    const [to, setTo] = useState("");
    const [items, setItems] = useState<IDelivery[] | null>(null);
    const [cursor, setCursor] = useState<string | null>(null);
    const [detail, setDetail] = useState<IDelivery | null>(null);
    const [busy, setBusy] = useState(false);
    const [failure, setFailure] = useState<string | null>(null);
    const pending = useRef(false);
    const active = useRef(true);
    const applied = useRef<Record<string, string | number>>({ limit: 25 });

    const current = () => active.current && isCurrent();

    const request = async (kind: "filter" | "more" | "detail", item?: IDelivery, overrideView?: string) => {
        if (!current() || pending.current) return;
        if (kind === "filter" && from && to && from >= to) {
            setFailure("dateRangeError");
            return;
        }
        pending.current = true;
        setBusy(true);
        setFailure(null);
        setDetail(null);
        const effectiveView = overrideView ?? view;
        if (kind === "filter") {
            applied.current = {
                limit: 25,
                view: effectiveView,
                ...(status ? { status } : {}),
                ...(from ? { created_from: `${from}T00:00:00.000Z` } : {}),
                ...(to ? { created_to: `${to}T00:00:00.000Z` } : {}),
            };
            setItems(null);
            setCursor(null);
        }
        try {
            const options = { validateStatus: () => true, env: { interceptToast: true } as never };
            const response =
                kind === "detail" && item
                    ? await api.get<IDelivery>(
                          `/settings/mail/deliveries/${encodeURIComponent(item.source)}/${encodeURIComponent(item.uid)}`,
                          options
                      )
                    : await api.get<IHistory>("/settings/mail/deliveries", {
                          ...options,
                          params: { ...applied.current, ...(kind === "more" && cursor ? { cursor } : {}) },
                      });
            if (!current()) return;
            if (response.status === 401 || response.status === 403) {
                onPermissionDenied();
                return;
            }
            if (response.status !== 200) {
                setFailure(response.status === 404 ? "detailMissing" : "historyError");
                return;
            }
            if (kind === "detail") setDetail(response.data as IDelivery);
            else {
                const page = response.data as IHistory;
                setItems((previous) =>
                    kind === "more"
                        ? [...(previous ?? []), ...page.items.filter((row) => !previous?.some((old) => old.key === row.key))].slice(0, 250)
                        : page.items.slice(0, 25)
                );
                setCursor(page.next_cursor);
            }
        } catch {
            if (current()) setFailure("historyError");
        } finally {
            if (current()) {
                pending.current = false;
                setBusy(false);
            }
        }
    };

    useEffect(() => {
        active.current = true;
        return () => {
            active.current = false;
        };
    }, []);

    const topicGroups = useMemo(() => {
        if (!items) return [];
        const map = new Map<string, { meta: ITopicMeta; rows: IDelivery[]; recipients: string[]; sentCount: number; failedCount: number }>();
        for (const row of items) {
            const meta = resolveTopic(row);
            const existing = map.get(meta.id) ?? { meta, rows: [], recipients: [], sentCount: 0, failedCount: 0 };
            existing.rows.push(row);
            const rec = row.recipient || row.recipient_masked;
            if (rec && !existing.recipients.includes(rec)) existing.recipients.push(rec);
            if (row.status === "sent" || row.status === "confirmed_sent") existing.sentCount++;
            else if (row.status === "failed") existing.failedCount++;
            map.set(meta.id, existing);
        }
        return Array.from(map.values());
    }, [items]);

    const errorCode = detail?.safe_error_code;
    const safeError =
        errorCode &&
        [
            "worker_outcome_unknown",
            "error_detail_unavailable",
            "smtp_rejected",
            "authentication_failed",
            "connection_failed",
            "tls_failed",
            "timeout",
            "transport_error",
        ].includes(errorCode)
            ? errorCode
            : "unknownError";
    const attempt = detail && evidence.includes(detail.attempt_evidence) ? detail.attempt_evidence : "unknown";
    const actualAttempt = detail?.source === "smtp_attempt";
    const stateLabel = (value: string) => t(`settings.mail.status_${statuses.includes(value) ? value : "unknown"}`);

    const renderRow = (item: IDelivery) => {
        const displayRecipient = item.recipient || item.recipient_masked;
        const when = item.started_at || item.created_at;
        return (
            <li
                key={item.key}
                className="flex flex-col gap-2 rounded-xl border border-border/60 bg-background/70 p-3 sm:flex-row sm:items-center sm:justify-between"
            >
                <div className="min-w-0 flex-1 space-y-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                        <span className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-muted/60 px-2 py-0.5 text-xs font-medium text-foreground">
                            <IconComponent icon="user" size="3" className="text-muted-foreground" />
                            <span className="break-all">{displayRecipient}</span>
                        </span>
                        <span className={cn("inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium", statusPillTone(item.status))}>
                            {stateLabel(item.status)}
                        </span>
                        {item.source === "smtp_attempt" && item.subject && <span className="truncate text-xs text-muted-foreground">{item.subject}</span>}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                        <time dateTime={when} title={formatDateTime(new Date(when), i18n.language)}>
                            {formatDateDistance(new Date(when), i18n.language)}
                        </time>
                        <span>·</span>
                        <span>{t(`settings.mail.source_${item.source}`)}</span>
                    </div>
                </div>
                <Button size="sm" variant="outline" disabled={busy} className="shrink-0 self-start sm:self-center" onClick={() => void request("detail", item)}>
                    {t("settings.mail.viewDelivery", { id: item.uid })}
                </Button>
            </li>
        );
    };

    return (
        <Card.Root>
            <Card.Header className="flex flex-row flex-wrap items-center justify-between gap-2">
                <Card.Title>{t("settings.mail.history")}</Card.Title>
                <div className="inline-flex rounded-lg border border-border/70 bg-muted/40 p-0.5 text-xs">
                    <button
                        type="button"
                        onClick={() => setGroupByTopic(true)}
                        className={cn(
                            "rounded-md px-2.5 py-1 font-medium transition-colors",
                            groupByTopic ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
                        )}
                    >
                        {t("settings.interfaceText.Group by topic")}
                    </button>
                    <button
                        type="button"
                        onClick={() => setGroupByTopic(false)}
                        className={cn(
                            "rounded-md px-2.5 py-1 font-medium transition-colors",
                            !groupByTopic ? "bg-background text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground"
                        )}
                    >
                        {t("settings.interfaceText.Chronological list")}
                    </button>
                </div>
            </Card.Header>
            <Card.Content className="space-y-4">
                <p className="text-xs text-muted-foreground">{t("settings.mail.historyCoverage")}</p>
                <form
                    className="space-y-3 rounded-xl border border-border/60 bg-muted/20 p-3.5"
                    onSubmit={(event) => {
                        event.preventDefault();
                        void request("filter");
                    }}
                >
                    <fieldset disabled={busy} className="grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-4">
                        <label className="block min-w-0 space-y-1 text-xs">
                            <span className="text-muted-foreground">{t("settings.mail.historyView")}</span>
                            <select className={InputVariants()} value={view} onChange={(event) => setView(event.target.value)}>
                                <option value="attempts">{t("settings.mail.attemptView")}</option>
                                <option value="legacy">{t("settings.mail.legacyView")}</option>
                            </select>
                        </label>
                        <label className="block min-w-0 space-y-1 text-xs">
                            <span className="text-muted-foreground">{t("settings.mail.statusFilter")}</span>
                            <select className={InputVariants()} value={status} onChange={(event) => setStatus(event.target.value)}>
                                <option value="">{t("settings.mail.allStatuses")}</option>
                                {statuses.map((value) => (
                                    <option key={value} value={value}>
                                        {stateLabel(value)}
                                    </option>
                                ))}
                            </select>
                        </label>
                        <label className="block min-w-0 space-y-1 text-xs">
                            <span className="text-muted-foreground">{t("settings.mail.createdFrom")}</span>
                            <Input type="date" value={from} onChange={(event) => setFrom(event.target.value)} />
                        </label>
                        <label className="block min-w-0 space-y-1 text-xs">
                            <span className="text-muted-foreground">{t("settings.mail.createdTo")}</span>
                            <Input type="date" value={to} onChange={(event) => setTo(event.target.value)} />
                        </label>
                    </fieldset>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-[11px] text-muted-foreground">{t("settings.mail.dateHelp")}</p>
                        <Button type="submit" size="sm" disabled={busy}>
                            {t("settings.mail.loadHistory")}
                        </Button>
                    </div>
                </form>

                {busy && <p role="status" className="text-xs text-muted-foreground">{t("common.Loading...")}</p>}
                {failure && <p role="alert" className="text-xs text-destructive">{t(`settings.mail.${failure}`)}</p>}
                {items?.length === 0 && (
                    <div role="status" className="rounded-xl border border-dashed border-border/70 p-6 text-center text-xs text-muted-foreground">
                        {t("settings.mail.noHistory")}
                    </div>
                )}

                {items && items.length > 0 && groupByTopic && (
                    <div className="space-y-3" aria-label={t("settings.mail.history")}>
                        {topicGroups.map((group) => (
                            <details
                                key={group.meta.id}
                                open
                                className="group rounded-xl border border-border/70 bg-card/60 p-3.5"
                            >
                                <summary className="flex cursor-pointer list-none flex-wrap items-center justify-between gap-2">
                                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                                        <span className={cn("inline-flex items-center gap-1.5 rounded-lg border px-2 py-1 text-xs font-semibold", group.meta.tone)}>
                                            <IconComponent icon={group.meta.icon} size="3.5" />
                                            <span>{group.meta.label}</span>
                                        </span>
                                        <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium tabular-nums text-foreground">
                                            {t("settings.interfaceText.Message total", { total: group.rows.length })}
                                        </span>
                                        {group.sentCount > 0 && (
                                            <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] text-emerald-400">
                                                {t("settings.interfaceText.Sent total", { total: group.sentCount })}
                                            </span>
                                        )}
                                        {group.failedCount > 0 && (
                                            <span className="rounded-full border border-rose-500/30 bg-rose-500/10 px-2 py-0.5 text-[11px] text-rose-400">
                                                {t("settings.interfaceText.Failed total", { total: group.failedCount })}
                                            </span>
                                        )}
                                    </div>
                                    <div className="flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
                                        <span>{t("settings.interfaceText.Recipients")}</span>
                                        {group.recipients.slice(0, 3).map((rec) => (
                                            <span key={rec} className="rounded bg-muted/80 px-1.5 py-0.5 font-mono text-[10px] text-foreground/85">
                                                {rec}
                                            </span>
                                        ))}
                                        {group.recipients.length > 3 && <span>+{group.recipients.length - 3}</span>}
                                    </div>
                                </summary>
                                <ul className="mt-3 space-y-2 border-t border-border/50 pt-3">{group.rows.map(renderRow)}</ul>
                            </details>
                        ))}
                    </div>
                )}

                {items && items.length > 0 && !groupByTopic && (
                    <ul className="space-y-2" aria-label={t("settings.mail.history")}>
                        {items.map(renderRow)}
                    </ul>
                )}

                {cursor && items && items.length < 250 && (
                    <Button variant="outline" size="sm" disabled={busy} onClick={() => void request("more")}>
                        {t("settings.mail.loadMore")}
                    </Button>
                )}
                {items && items.length >= 250 && <p className="text-xs text-muted-foreground">{t("settings.mail.historyLimit")}</p>}

                <div aria-live="polite">
                    {detail && (
                        <section aria-label={t("settings.mail.deliveryDetail")} className="space-y-3 break-words rounded-xl border border-primary/30 bg-card/80 p-4">
                            <h3 className="text-sm font-semibold">{t("settings.mail.deliveryDetail")}</h3>
                            <dl className="grid gap-2 text-xs sm:grid-cols-2">
                                {[
                                    ["recipient", detail.recipient || detail.recipient_masked],
                                    ["statusFilter", stateLabel(detail.status)],
                                    ["source", t(`settings.mail.source_${detail.source}`)],
                                    ["trigger", detail.trigger],
                                    ...(detail.template ? [["template", detail.template]] : []),
                                    ...(actualAttempt
                                        ? [
                                              ["subject", detail.subject || t("settings.mail.notRecorded")],
                                              ["outboxKey", detail.outbox_key || t("settings.mail.notRecorded")],
                                          ]
                                        : []),
                                    ["recordedAttemptCount", detail.recorded_attempt_count?.toString() ?? t("settings.mail.notRecorded")],
                                    [
                                        "retryProvenance",
                                        t(
                                            `settings.mail.${
                                                detail.recorded_attempt_count == null
                                                    ? "retryUnknown"
                                                    : detail.recorded_attempt_count === 0
                                                      ? "noRecordedAttempts"
                                                      : detail.recorded_attempt_count === 1
                                                        ? "oneRecordedAttempt"
                                                        : "multipleRecordedAttempts"
                                            }`
                                        ),
                                    ],
                                    ["attemptEvidence", t(`settings.mail.evidence_${attempt}`)],
                                    [actualAttempt ? "startedAt" : "createdAt", detail.started_at || detail.created_at],
                                    ...(detail.completed_at ? [["completedAt", detail.completed_at]] : []),
                                    ...(detail.sent_at ? [["sentAt", detail.sent_at]] : []),
                                    ...(detail.safe_error_code ? [["safeError", t(`settings.mail.${safeError === "timeout" ? "attemptTimeout" : safeError}`)]] : []),
                                ].map(([label, value]) => (
                                    <div key={label} className="min-w-0">
                                        <dt className="text-muted-foreground">{t(`settings.mail.${label}`)}</dt>
                                        <dd className="break-all font-medium text-foreground">{value}</dd>
                                    </div>
                                ))}
                            </dl>
                            {detail.resources && detail.resources.length > 0 && (
                                <div className="flex flex-wrap gap-2 border-t border-border/50 pt-2">
                                    {detail.resources.map((resource, index) => (
                                        <a
                                            key={`${resource.kind}:${resource.project_uid}:${resource.card_uid ?? index}`}
                                            className="text-xs text-primary underline"
                                            href={
                                                resource.kind === "card" && resource.card_uid
                                                    ? ROUTES.BOARD.CARD(encodeURIComponent(resource.project_uid), encodeURIComponent(resource.card_uid))
                                                    : ROUTES.BOARD.MAIN(encodeURIComponent(resource.project_uid))
                                            }
                                        >
                                            {t(`settings.mail.${resource.kind === "card" ? "relatedCard" : "relatedBoard"}`)}
                                        </a>
                                    ))}
                                </div>
                            )}
                            <p className="text-xs text-muted-foreground">{t("settings.mail.historyUnknown")}</p>
                            <p className="text-xs text-muted-foreground">{t("settings.mail.inboxUnverified")}</p>
                        </section>
                    )}
                </div>
            </Card.Content>
        </Card.Root>
    );
}
