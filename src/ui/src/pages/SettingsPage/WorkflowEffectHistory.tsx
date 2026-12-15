import { workflowActionLabels, workflowConditionLabels, workflowEventLabel } from "./WorkflowRuleEditor";
import { useInfiniteQuery } from "@tanstack/react-query";
import { ChevronRight, ExternalLink, RefreshCw } from "lucide-react";
import { useTranslation } from "react-i18next";
import Button from "@/components/base/Button";
import Table from "@/components/base/Table";
import { api } from "@/core/helpers/Api";
import useAuthStore from "@/core/stores/AuthStore";
import { formatDateTime, formatNumber } from "@/core/utils/LocaleFormat";
import type { IWorkflowRule, TWorkflowAction, TWorkflowCondition } from "@/controllers/api/settings/workflowStages/useWorkflowStages";

interface IEffectRun {
    uid: string;
    stage_revision: string;
    source: string;
    status: string;
    effects: string[];
    started_at: string;
    finished_at: string;
    duration_ms: number;
    result: { completed?: number; stopped?: number; notified?: number; accepted?: number; skipped?: number };
    project_uid: string;
    card_uid: string;
    actor_uid: string;
    actor_type: string;
    profile?: { uid: string; display_name: string } | null;
    error_code?: string | null;
}
type TAdmittedRuleSnapshot = Readonly<Omit<IWorkflowRule, "uid" | "revision" | "conditions" | "actions">> & {
    readonly stage_key: string;
    readonly uid: string;
    readonly revision: number;
    readonly conditions: ReadonlyArray<Readonly<TWorkflowCondition>>;
    readonly actions: ReadonlyArray<Readonly<TWorkflowAction & { uid: string }>>;
};
interface IActionAttempt {
    attempt: number;
    status: string;
    started_at: string | null;
    finished_at: string | null;
    error_code: string | null;
}
interface IRuleRun {
    uid: string;
    rule_uid: string;
    rule_revision: number;
    configured_by_uid: string | null;
    rule_snapshot: TAdmittedRuleSnapshot;
    event_id: string;
    event_type: string;
    occurred_at: string;
    actor_uid: string | null;
    actor_type: string;
    project_uid: string;
    card_uid: string;
    residency: string;
    condition_results: { kind: string; matched: boolean }[];
    status: string;
    actions: {
        uid: string;
        action_uid: string;
        kind: string;
        executor_uid: string | null;
        executor_type: string;
        status: string;
        attempt: number;
        attempts?: IActionAttempt[];
        idempotency_key: string;
        result: Record<string, unknown>;
        error_code: string | null;
        started_at: string | null;
        finished_at: string | null;
    }[];
}
interface IHistoryPage {
    items: IRuleRun[];
    legacy_items: IEffectRun[];
    next_cursor: string | null;
}

export default function WorkflowEffectHistory({ stageUID, actorUID, canRead }: { stageUID: string; actorUID: string; canRead: boolean }) {
    const [t, i18n] = useTranslation();
    const identity = useAuthStore((state) => state.getIdentityVersion());
    const session = useAuthStore((state) => state.getSessionVersion());
    const currentUID = useAuthStore((state) => state.currentUser?.uid);
    const allowed = canRead && currentUID === actorUID;
    const query = useInfiniteQuery({
        queryKey: ["workflow-effect-history", actorUID, identity, session, stageUID, allowed],
        enabled: allowed,
        initialPageParam: undefined as string | undefined,
        queryFn: async ({ pageParam, signal }) => {
            const { data } = await api.get<IHistoryPage>(`/settings/workflow-stages/${encodeURIComponent(stageUID)}/history`, {
                params: { before: pageParam },
                signal,
            });
            const auth = useAuthStore.getState();
            if (
                signal.aborted ||
                auth.currentUser?.uid !== actorUID ||
                auth.getIdentityVersion() !== identity ||
                auth.getSessionVersion() !== session
            ) {
                throw new DOMException("Workflow history request cancelled", "AbortError");
            }
            return data;
        },
        getNextPageParam: (page) => page.next_cursor ?? undefined,
        retry: false,
        gcTime: 0,
        staleTime: 0,
        refetchOnWindowFocus: true,
    });
    const effectLabel = (key: string) => {
        if (key === "complete_checkitems") return t("settings.Complete unchecked items");
        if (key === "stop_running_timers") return t("settings.Stop running timers");
        if (key === "notify_author_on_entry") return t("settings.Notify the author when someone else enters this stage");
        if (key === "compact_comments") return t("settings.Compact comments");
        if (key === "auto_archive") return t("settings.Auto archive cards");
        if (key.startsWith("bot:")) return `${t("settings.Bot")}: ${key.slice(4)}`;
        if (key === "card_moved") return t("settings.Card moved hook");
        if (key === "bot_cron_scheduled") return t("settings.Card schedule");
        return t("settings.Unknown effect");
    };
    const statusLabel = (status: string) => {
        const labels: Record<string, string> = {
            queued: "Queued",
            succeeded: "Succeeded",
            accepted: "Dispatch accepted",
            skipped: "Skipped",
            running: "Running",
            failed: "Failed",
            cancelled: "Cancelled",
            uncertain: "Uncertain",
        };
        return t(`settings.${labels[status] ?? "Unknown status"}`);
    };
    const date = (value: string) => {
        const parsed = new Date(value);
        return Number.isNaN(parsed.getTime()) ? t("settings.Unknown time") : formatDateTime(parsed, i18n.resolvedLanguage ?? i18n.language);
    };
    const duration = (milliseconds: number) =>
        formatNumber(milliseconds / 1000, i18n.language, {
            style: "unit",
            unit: "second",
            unitDisplay: "short",
            maximumFractionDigits: 3,
        });
    const snapshotDescription = t("settings.Configuration captured when this run was admitted. Later rule edits do not change this evidence.");
    const actionLabel = (kind: string) => t(`settings.${workflowActionLabels[kind as keyof typeof workflowActionLabels] ?? "Unknown effect"}`);
    const elapsed = (started: string | null, finished: string | null) => {
        const milliseconds = started && finished ? Date.parse(finished) - Date.parse(started) : NaN;
        return Number.isFinite(milliseconds) && milliseconds >= 0 ? duration(milliseconds) : t("settings.Duration unavailable");
    };
    const executorLabel = (run: IRuleRun, action: IRuleRun["actions"][number]) => {
        const captured = run.rule_snapshot?.actions.find((item) => item.uid === action.action_uid);
        const label =
            captured?.executor.kind === "compactor"
                ? "Dedicated compactor"
                : action.executor_type === "bot"
                  ? "Bot"
                  : action.executor_type === "user"
                    ? "User"
                    : "Execution profile";
        return `${t(`settings.${label}`)}${action.executor_uid ? ` ${action.executor_uid}` : ""}`;
    };
    const statusBadgeClass = (status: string) => {
        if (status === "succeeded") {
            return "border-emerald-500/30 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300";
        }
        if (status === "failed" || status === "cancelled") {
            return "border-destructive/30 bg-destructive/15 text-destructive";
        }
        if (status === "skipped" || status === "running" || status === "uncertain" || status === "partial") {
            return "border-amber-500/30 bg-amber-500/15 text-amber-700 dark:text-amber-300";
        }
        if (status === "accepted") {
            return "border-sky-500/30 bg-sky-500/15 text-sky-700 dark:text-sky-300";
        }
        return "border-border bg-muted text-muted-foreground";
    };
    const runs = [...new Map(query.data?.pages.flatMap((page) => page.items).map((row) => [row.uid, row])).values()];
    const rows = [...new Map(query.data?.pages.flatMap((page) => page.legacy_items).map((row) => [row.uid, row])).values()];
    if (!allowed)
        return (
            <p role="alert" className="mt-5 rounded-lg border border-border bg-muted/40 px-4 py-3 text-sm text-muted-foreground">
                {t("settings.History access unavailable")}
            </p>
        );
    return (
        <section className="mt-5 min-w-0 space-y-4" aria-label={t("settings.Effect history")} aria-busy={query.isFetching}>
            <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="min-w-0 text-sm text-muted-foreground">{t("settings.Only effects on cards you can currently read are shown.")}</p>
                <Button type="button" variant="outline" size="sm" disabled={query.isFetching} onClick={() => void query.refetch()}>
                    <RefreshCw aria-hidden="true" className={`mr-1.5 h-3.5 w-3.5 ${query.isFetching ? "animate-spin" : ""}`} />
                    {t("common.Refresh")}
                </Button>
            </div>
            {query.isError ? (
                <div role="alert" className="space-y-2.5 rounded-lg border border-destructive/30 bg-destructive/10 p-4 text-sm text-destructive">
                    <p className="font-medium">{t("settings.Could not load effect history")}</p>
                    <Button type="button" variant="outline" size="sm" onClick={() => void query.refetch()}>
                        {t("common.Retry")}
                    </Button>
                </div>
            ) : query.isPending ? (
                <p role="status" className="rounded-lg border border-border bg-muted/30 px-4 py-6 text-center text-sm text-muted-foreground">
                    {t("common.Loading...")}
                </p>
            ) : !rows.length && !runs.length ? (
                <p className="rounded-lg border border-dashed border-border bg-muted/20 px-4 py-8 text-center text-sm text-muted-foreground">
                    {t("settings.No recorded effects")}
                </p>
            ) : (
                <div className="min-w-0 space-y-3">
                    {runs.map((run) => (
                        <article
                            key={run.uid}
                            aria-label={run.event_id}
                            className="min-w-0 space-y-3 rounded-lg border border-border bg-card p-3.5 text-sm shadow-sm sm:p-4"
                        >
                            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 pb-2.5">
                                <div className="flex min-w-0 flex-wrap items-center gap-2">
                                    <time dateTime={run.occurred_at} className="text-xs font-medium tabular-nums text-foreground">
                                        {date(run.occurred_at)}
                                    </time>
                                    <span
                                        data-run-status={run.status}
                                        className={`inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-xs font-medium ${statusBadgeClass(run.status)}`}
                                    >
                                        {statusLabel(run.status)}
                                    </span>
                                </div>
                                <a
                                    className="inline-flex shrink-0 items-center gap-1 rounded-md border border-border bg-background px-2.5 py-1 text-xs font-medium text-foreground transition-colors hover:bg-muted"
                                    target="_blank"
                                    rel="noreferrer"
                                    href={`/board/${encodeURIComponent(run.project_uid)}/${encodeURIComponent(run.card_uid)}`}
                                >
                                    {t("settings.Open card")}
                                    <ExternalLink aria-hidden="true" className="h-3 w-3 text-muted-foreground" />
                                </a>
                            </div>
                            <dl className="grid min-w-0 grid-cols-1 gap-x-4 gap-y-1.5 text-xs text-muted-foreground sm:grid-cols-2">
                                <div className="min-w-0 break-words">
                                    <dt className="inline font-medium text-foreground/80">{t("settings.Rule")}: </dt>
                                    <dd className="inline">
                                        {run.rule_snapshot?.name ? (
                                            <>
                                                <span className="font-medium text-foreground">{run.rule_snapshot.name}</span>{" "}
                                                <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px] break-all text-muted-foreground">
                                                    ({run.rule_uid})
                                                </code>
                                            </>
                                        ) : (
                                            <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px] break-all text-muted-foreground">
                                                {run.rule_uid}
                                            </code>
                                        )}
                                        <span className="mx-1 text-muted-foreground/60">·</span>
                                        <span>
                                            {t("settings.Revision")}: {run.rule_revision}
                                        </span>
                                    </dd>
                                </div>
                                <div className="min-w-0 break-words">
                                    <dt className="inline font-medium text-foreground/80">{t("settings.Trigger")}: </dt>
                                    <dd className="inline">
                                        <span className="text-foreground">{workflowEventLabel(run.event_type, t)}</span>
                                        <span className="mx-1 text-muted-foreground/60">·</span>
                                        <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px] break-all text-muted-foreground">
                                            {run.event_id}
                                        </code>
                                    </dd>
                                </div>
                                <div className="min-w-0 break-words">
                                    <dt className="inline font-medium text-foreground/80">{t("settings.Actor")}: </dt>
                                    <dd className="inline">
                                        <span>{run.actor_type}</span>
                                        {run.actor_uid ? (
                                            <>
                                                {" "}
                                                <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px] break-all text-muted-foreground">
                                                    {run.actor_uid}
                                                </code>
                                            </>
                                        ) : null}
                                    </dd>
                                </div>
                                <div className="min-w-0 break-words">
                                    <dt className="inline font-medium text-foreground/80">{t("settings.Settings author")}: </dt>
                                    <dd className="inline">
                                        {run.configured_by_uid ? (
                                            <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px] break-all text-muted-foreground">
                                                {run.configured_by_uid}
                                            </code>
                                        ) : (
                                            <span>{t("settings.Unknown settings author")}</span>
                                        )}
                                    </dd>
                                </div>
                            </dl>
                            <details className="group min-w-0 rounded-md border border-border/70 bg-muted/20">
                                <summary className="flex cursor-pointer list-none items-center gap-1.5 px-3 py-2 text-xs font-medium text-foreground select-none hover:bg-muted/40 [&::-webkit-details-marker]:hidden">
                                    <ChevronRight
                                        aria-hidden="true"
                                        className="h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-90"
                                    />
                                    {t("settings.Rule details")}
                                </summary>
                                <div className="min-w-0 space-y-3 border-t border-border/70 p-3 text-xs">
                                    <div className="space-y-2">
                                        <p className="text-muted-foreground">
                                            <span className="font-medium text-foreground/80">{t("settings.Stage residency")}:</span>{" "}
                                            <span className="tabular-nums">{date(run.residency)}</span>
                                        </p>
                                        {!!run.condition_results.length && (
                                            <ul className="flex flex-wrap gap-1.5">
                                                {run.condition_results.map((condition, index) => (
                                                    <li
                                                        key={index}
                                                        className={`inline-flex max-w-full flex-wrap items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium break-words ${
                                                            condition.matched
                                                                ? "border-emerald-500/30 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300"
                                                                : "border-border bg-muted text-muted-foreground"
                                                        }`}
                                                    >
                                                        {workflowConditionLabels[condition.kind as keyof typeof workflowConditionLabels]
                                                            ? t(`settings.${workflowConditionLabels[condition.kind as keyof typeof workflowConditionLabels]}`)
                                                            : condition.kind}
                                                        : {t(condition.matched ? "settings.Matched" : "settings.Not matched")}
                                                    </li>
                                                ))}
                                            </ul>
                                        )}
                                    </div>
                                    {!!run.actions.length && (
                                        <div className="min-w-0 space-y-2.5">
                                            {run.actions.map((action) => (
                                                <div
                                                    key={action.uid}
                                                    className="min-w-0 space-y-2 rounded-md border border-border bg-card p-3"
                                                >
                                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                                        <p className="min-w-0 font-medium text-foreground break-words">
                                                            {actionLabel(action.kind)}
                                                        </p>
                                                        <span
                                                            className={`inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-xs font-medium ${statusBadgeClass(action.status)}`}
                                                        >
                                                            {statusLabel(action.status)}
                                                        </span>
                                                    </div>
                                                    <div className="grid min-w-0 grid-cols-1 gap-x-4 gap-y-1 text-muted-foreground sm:grid-cols-2">
                                                        <p className="min-w-0 break-all">
                                                            <span className="font-medium text-foreground/80">{t("settings.Executor")}:</span>{" "}
                                                            {executorLabel(run, action)}
                                                        </p>
                                                        <p className="tabular-nums">
                                                            <span className="font-medium text-foreground/80">{t("settings.Duration")}:</span>{" "}
                                                            {elapsed(action.started_at, action.finished_at)}
                                                        </p>
                                                        <p className="tabular-nums">
                                                            <span className="font-medium text-foreground/80">{t("settings.Attempt")}:</span>{" "}
                                                            {action.attempt}
                                                        </p>
                                                        {action.started_at && (
                                                            <p className="tabular-nums">
                                                                <span className="font-medium text-foreground/80">{t("settings.Started")}:</span>{" "}
                                                                {date(action.started_at)}
                                                            </p>
                                                        )}
                                                        {action.finished_at && (
                                                            <p className="tabular-nums">
                                                                <span className="font-medium text-foreground/80">{t("settings.Finished")}:</span>{" "}
                                                                {date(action.finished_at)}
                                                            </p>
                                                        )}
                                                        <p className="min-w-0 break-all sm:col-span-2">
                                                            <span className="font-medium text-foreground/80">{t("settings.Action")}:</span>{" "}
                                                            <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px] text-muted-foreground">
                                                                {action.action_uid}
                                                            </code>
                                                            <span className="mx-1 text-muted-foreground/60">·</span>
                                                            <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px] text-muted-foreground">
                                                                {action.idempotency_key}
                                                            </code>
                                                        </p>
                                                    </div>
                                                    {action.status === "accepted" && (
                                                        <p className="rounded-md border border-sky-500/30 bg-sky-500/10 px-2.5 py-1.5 text-sky-700 dark:text-sky-300">
                                                            {t("settings.Dispatch accepted; see bot logs for execution details.")}
                                                        </p>
                                                    )}
                                                    {action.error_code && (
                                                        <p className="rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 font-medium text-destructive break-all">
                                                            {t("settings.Error code")}: {action.error_code}
                                                        </p>
                                                    )}
                                                    {!!action.attempts?.length && (
                                                        <section
                                                            aria-label={t("settings.Attempt history")}
                                                            className="min-w-0 space-y-2 border-t border-border/70 pt-2"
                                                        >
                                                            <p className="font-medium text-foreground">{t("settings.Attempt history")}</p>
                                                            <ol className="space-y-2 border-l-2 border-border pl-3">
                                                                {action.attempts.map((attempt, index) => (
                                                                    <li
                                                                        key={`${attempt.attempt}-${index}`}
                                                                        className="min-w-0 space-y-1 rounded-md border border-border/70 bg-muted/30 p-2.5"
                                                                    >
                                                                        <div className="flex flex-wrap items-center justify-between gap-1.5">
                                                                            <p className="font-medium text-foreground tabular-nums">
                                                                                {t("settings.Attempt")}: {attempt.attempt}
                                                                            </p>
                                                                            <span
                                                                                className={`inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${statusBadgeClass(attempt.status)}`}
                                                                            >
                                                                                {statusLabel(attempt.status)}
                                                                            </span>
                                                                        </div>
                                                                        <div className="flex flex-wrap gap-x-4 gap-y-0.5 text-muted-foreground tabular-nums">
                                                                            {attempt.started_at && (
                                                                                <p>
                                                                                    {t("settings.Started")}: {date(attempt.started_at)}
                                                                                </p>
                                                                            )}
                                                                            {attempt.finished_at && (
                                                                                <p>
                                                                                    {t("settings.Finished")}: {date(attempt.finished_at)}
                                                                                </p>
                                                                            )}
                                                                            <p>
                                                                                {t("settings.Duration")}: {elapsed(attempt.started_at, attempt.finished_at)}
                                                                            </p>
                                                                        </div>
                                                                        {attempt.error_code && (
                                                                            <p className="rounded border border-destructive/30 bg-destructive/10 px-2 py-1 font-medium text-destructive break-all">
                                                                                {t("settings.Error code")}: {attempt.error_code}
                                                                            </p>
                                                                        )}
                                                                    </li>
                                                                ))}
                                                            </ol>
                                                        </section>
                                                    )}
                                                    <div className="min-w-0 rounded-md bg-muted/50 px-2.5 py-2 text-muted-foreground">
                                                        <p className="break-all">
                                                            <span className="font-medium text-foreground/80">
                                                                {t("settings.Result references")}:
                                                            </span>{" "}
                                                            <code className="font-mono text-[11px] text-foreground">
                                                                {JSON.stringify(action.result)}
                                                            </code>
                                                        </p>
                                                    </div>
                                                </div>
                                            ))}
                                        </div>
                                    )}
                                    <section
                                        className="min-w-0 space-y-1.5 border-t border-border/70 pt-3"
                                        aria-label={t("settings.Historical rule snapshot")}
                                    >
                                        <p className="font-medium text-foreground">{t("settings.Historical rule snapshot")}</p>
                                        <p className="text-xs text-muted-foreground">{snapshotDescription}</p>
                                        <pre className="max-h-60 max-w-full overflow-auto whitespace-pre-wrap break-words rounded-md border border-border bg-muted/60 p-3 font-mono text-xs text-foreground">
                                            {JSON.stringify(run.rule_snapshot, null, 2)}
                                        </pre>
                                    </section>
                                </div>
                            </details>
                        </article>
                    ))}
                    {!!rows.length && (
                        <div className="min-w-0 space-y-2 pt-2">
                            <p className="text-xs font-medium text-muted-foreground">
                                {t("settings.Preserved historical effects (read only)")}
                            </p>
                            <div className="w-full min-w-0 overflow-x-auto rounded-lg border border-border bg-card">
                                <Table.Root tableOnly>
                                    <Table.Header>
                                        <Table.Row>
                                            <Table.Head className="px-3 py-2.5 sm:px-4">{t("settings.Triggered")}</Table.Head>
                                            <Table.Head className="px-3 py-2.5 sm:px-4">{t("settings.Source")}</Table.Head>
                                            <Table.Head className="px-3 py-2.5 sm:px-4">{t("settings.Execution status")}</Table.Head>
                                            <Table.Head className="hidden px-3 py-2.5 sm:table-cell sm:px-4">{t("settings.Duration")}</Table.Head>
                                        </Table.Row>
                                    </Table.Header>
                                    <Table.Body>
                                        {rows.map((row) => (
                                            <Table.Row key={row.uid}>
                                                <Table.Cell className="min-w-0 px-3 py-2.5 align-top sm:min-w-40 sm:px-4 sm:py-3">
                                                    <time dateTime={row.started_at} className="text-xs font-medium tabular-nums text-foreground">
                                                        {date(row.started_at)}
                                                    </time>
                                                    <p className="mt-1 text-xs text-muted-foreground tabular-nums sm:hidden">
                                                        {t("settings.Duration")}: {duration(row.duration_ms)}
                                                    </p>
                                                    <details className="group mt-2 min-w-0 text-xs">
                                                        <summary className="inline-flex cursor-pointer list-none items-center gap-1 font-medium text-foreground select-none hover:underline [&::-webkit-details-marker]:hidden">
                                                            <ChevronRight
                                                                aria-hidden="true"
                                                                className="h-3.5 w-3.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-90"
                                                            />
                                                            {t("settings.Effect details")}
                                                        </summary>
                                                        <div className="mt-2 min-w-0 space-y-1.5 rounded-md border border-border/70 bg-muted/30 p-2.5 text-xs text-muted-foreground break-words">
                                                            <p className="break-all">
                                                                <span className="font-medium text-foreground/80">{t("settings.Revision")}:</span>{" "}
                                                                <code className="rounded bg-muted px-1 py-0.5 font-mono text-[11px]">
                                                                    {row.stage_revision}
                                                                </code>
                                                            </p>
                                                            <ul className="list-disc space-y-0.5 pl-4 text-foreground">
                                                                {row.effects.map((key) => (
                                                                    <li key={key}>{effectLabel(key)}</li>
                                                                ))}
                                                            </ul>
                                                            {row.result.accepted !== undefined && (
                                                                <p className="rounded border border-sky-500/30 bg-sky-500/10 px-2 py-1 text-sky-700 dark:text-sky-300">
                                                                    {t("settings.Dispatch accepted; see bot logs for execution details.")}
                                                                </p>
                                                            )}
                                                            {row.result.completed !== undefined && (
                                                                <p className="tabular-nums">
                                                                    {t("settings.Completed items")}: {formatNumber(row.result.completed, i18n.language)}
                                                                </p>
                                                            )}
                                                            {row.result.stopped !== undefined && (
                                                                <p className="tabular-nums">
                                                                    {t("settings.Stopped timers")}: {formatNumber(row.result.stopped, i18n.language)}
                                                                </p>
                                                            )}
                                                            {row.result.notified !== undefined && (
                                                                <p className="tabular-nums">
                                                                    {t("settings.Notifications created")}: {formatNumber(row.result.notified, i18n.language)}
                                                                </p>
                                                            )}
                                                            {!["running", "uncertain"].includes(row.status) && (
                                                                <p className="tabular-nums">
                                                                    {t("settings.Finished")}: {date(row.finished_at)}
                                                                </p>
                                                            )}
                                                            <p>
                                                                {row.actor_type === "profile"
                                                                    ? t("settings.Execution profile")
                                                                    : row.actor_type === "bot"
                                                                      ? t("settings.Bot")
                                                                      : t("settings.User")}
                                                            </p>
                                                            {row.profile && (
                                                                <p>
                                                                    {t("settings.Execution profile")}: {row.profile.display_name}
                                                                </p>
                                                            )}
                                                            {row.error_code && (
                                                                <p className="rounded border border-destructive/30 bg-destructive/10 px-2 py-1 font-medium text-destructive break-all">
                                                                    {t("settings.Error code")}: {row.error_code}
                                                                </p>
                                                            )}
                                                            <a
                                                                className="mt-1 inline-flex items-center gap-1 font-medium text-foreground underline underline-offset-2 hover:text-primary"
                                                                target="_blank"
                                                                rel="noreferrer"
                                                                href={`/board/${encodeURIComponent(row.project_uid)}/${encodeURIComponent(row.card_uid)}`}
                                                            >
                                                                {t("settings.Open card")}
                                                                <ExternalLink aria-hidden="true" className="h-3 w-3 text-muted-foreground" />
                                                            </a>
                                                        </div>
                                                    </details>
                                                </Table.Cell>
                                                <Table.Cell className="px-3 py-2.5 align-top text-xs sm:px-4 sm:py-3">
                                                    {row.source === "entry"
                                                        ? t("settings.Entry effects")
                                                        : row.source === "bot_entry"
                                                          ? t("settings.Entry bots")
                                                          : row.source === "bot_interval"
                                                            ? t("settings.Interval bots")
                                                            : row.source === "continuous"
                                                              ? t("settings.Continuous effects")
                                                              : row.source === "manual"
                                                                ? t("settings.Manual")
                                                                : t("settings.Unknown source")}
                                                </Table.Cell>
                                                <Table.Cell className="px-3 py-2.5 align-top sm:px-4 sm:py-3">
                                                    <span
                                                        className={`inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-xs font-medium ${statusBadgeClass(row.status)}`}
                                                    >
                                                        {statusLabel(row.status)}
                                                    </span>
                                                </Table.Cell>
                                                <Table.Cell className="hidden whitespace-nowrap px-3 py-2.5 align-top text-xs text-muted-foreground tabular-nums sm:table-cell sm:px-4 sm:py-3">
                                                    {duration(row.duration_ms)}
                                                </Table.Cell>
                                            </Table.Row>
                                        ))}
                                    </Table.Body>
                                </Table.Root>
                            </div>
                        </div>
                    )}
                </div>
            )}
            {!query.isError && query.hasNextPage && (
                <div className="flex justify-center pt-1">
                    <Button type="button" variant="outline" size="sm" disabled={query.isFetching} onClick={() => void query.fetchNextPage()}>
                        {query.isFetchingNextPage ? t("common.Loading...") : t("settings.More history")}
                    </Button>
                </div>
            )}
        </section>
    );
}
