import Button from "@/components/base/Button";
import IconComponent from "@/components/base/IconComponent";
import { cn } from "@/core/utils/ComponentUtils";
import { api } from "@/core/helpers/Api";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Decision, PollResponse, useDecisions } from "./DecisionContext";

export function DecisionStatus() {
    const [t] = useTranslation();
    const { message, pending, busy, retry, reload, stale } = useDecisions();
    return (
        <div className="space-y-2 has-[p:empty]:has-[p:only-child]:hidden">
            <p role="status" aria-live="polite" className="text-sm text-muted-foreground empty:hidden">
                {message}
            </p>
            {pending && (
                <>
                    <p>{t("card.decision.Retry exact")}</p>
                    <Button type="button" disabled={busy} onClick={retry}>
                        {t("card.decision.Retry")}
                    </Button>
                </>
            )}
            {(stale || pending) && (
                <Button type="button" disabled={busy} onClick={reload}>
                    {t("card.decision.Reload")}
                </Button>
            )}
        </div>
    );
}
export default function DecisionView({ decision }: { decision: Decision }) {
    const [t] = useTranslation();
    const { projectUID, cardUID, locked, execute, reconfirm, reload } = useDecisions();
    const [choice, setChoice] = useState("");
    const [optionUID, setOptionUID] = useState("");
    const [reason, setReason] = useState("");
    const [confirmed, setConfirmed] = useState(false);
    useEffect(() => {
        setConfirmed(false);
        setReason("");
        setChoice("");
        setOptionUID("");
    }, [decision.uid, decision.revision, reconfirm]);
    const [cancelling, setCancelling] = useState(false);
    const [cancelFailed, setCancelFailed] = useState(false);
    const columnApproval = decision.source_kind === "column_approval";
    const cancel = async () => {
        setCancelling(true);
        setCancelFailed(false);
        try {
            await api.delete(`/board/${projectUID}/card/${cardUID}/column-approval/${decision.round_id}`);
            reload();
        } catch {
            setCancelFailed(true);
        } finally {
            setCancelling(false);
        }
    };
    const poll = decision.source_kind === "poll" ? decision.poll : undefined;
    const hitl = decision.source_kind === "graph_approval";
    const canRespond = decision.allowed_actions.includes("respond");
    return (
        <article aria-label={decision.question} className="min-w-0 space-y-3 break-words rounded-lg border bg-background p-3 sm:p-4">
            <header className="flex flex-wrap items-start justify-between gap-2">
                <h3 className="min-w-0 whitespace-pre-wrap text-sm font-semibold">
                    {columnApproval ? t("board.columnApproval.Request title", { column: decision.question }) : decision.question}
                </h3>
                <span
                    className={
                        decision.state === "passed"
                            ? "rounded-full bg-emerald-500/10 px-2.5 py-1 text-xs font-medium text-emerald-700 dark:text-emerald-300"
                            : decision.state === "rejected"
                              ? "rounded-full bg-destructive/10 px-2.5 py-1 text-xs font-medium text-destructive"
                              : decision.state === "pending"
                                ? "rounded-full bg-primary/10 px-2.5 py-1 text-xs font-medium text-primary"
                                : "rounded-full bg-muted px-2.5 py-1 text-xs font-medium text-muted-foreground"
                    }
                >
                    <span className="sr-only">{t(hitl ? "card.decision.HITL policy state" : "card.decision.State")}: </span>
                    {t(`card.decision.${decision.state}`, { defaultValue: decision.state })}
                </span>
            </header>
            {hitl && (
                <div className="space-y-1">
                    <p>{t("card.decision.HITL")}</p>
                    <p>{t("card.decision.HITL manual resume")}</p>
                    {decision.state === "passed" && <p>{t("card.decision.HITL passed")}</p>}
                </div>
            )}
            {decision.blocked_reason && (
                <p>
                    {t("card.decision.Reason")}: {t(`card.decision.${decision.blocked_reason}`, { defaultValue: decision.blocked_reason })}
                </p>
            )}
            {(!columnApproval || decision.deadline) && (
                <p className="text-sm text-muted-foreground">
                    {t("card.decision.Deadline")}: {decision.deadline ? new Date(decision.deadline).toLocaleString() : t("card.decision.No deadline")}
                </p>
            )}
            {columnApproval ? (
                <div className="space-y-3 text-sm">
                    <ul className="flex flex-wrap gap-1.5 empty:hidden">
                        {decision.people?.map((person) => (
                            <li key={person.uid} className="rounded-full bg-muted px-2.5 py-1">
                                {person.label} · {t(`board.columnApproval.${person.vote}`)}
                            </li>
                        ))}
                        {decision.groups?.map((group) => (
                            <li key={`${group.kind}:${group.uid}`} className="rounded-full bg-muted px-2.5 py-1">
                                {group.label} · {group.approved}/{group.required}
                            </li>
                        ))}
                        {Object.entries(decision.bots ?? {}).map(([uid, vote]) => (
                            <li key={uid} className="inline-flex items-center gap-1 rounded-full bg-muted px-2.5 py-1">
                                <IconComponent icon={vote === "unavailable" ? "triangle-alert" : "bot"} size="3.5" aria-hidden="true" />
                                {decision.bot_labels?.[uid] ?? uid} · {t(`board.columnApproval.${vote}`)}
                            </li>
                        ))}
                    </ul>
                    {decision.effect_result?.status === "blocked" && (
                        <p role="status" className="rounded-lg border border-destructive/25 bg-destructive/5 px-3 py-2">
                            {t("board.columnApproval.Move blocked")} · {t(`board.columnApproval.${decision.effect_result.reason}`)}
                        </p>
                    )}
                    {decision.destinations && (
                        <dl className="grid grid-cols-2 gap-2 rounded-lg bg-muted/50 px-3 py-2">
                            <div className="min-w-0">
                                <dt className="text-xs text-muted-foreground">{t("board.columnApproval.On approval")}</dt>
                                <dd className="font-medium">{decision.destinations.passed.label ?? t("board.columnApproval.column")}</dd>
                            </div>
                            <div className="min-w-0">
                                <dt className="text-xs text-muted-foreground">{t("board.columnApproval.On rejection")}</dt>
                                <dd className="font-medium">{decision.destinations.rejected.label ?? t("board.columnApproval.column")}</dd>
                            </div>
                        </dl>
                    )}
                    {decision.can_cancel && (
                        <Button type="button" variant="secondary" disabled={locked || cancelling} onClick={() => void cancel()}>
                            {t("board.columnApproval.Cancel request")}
                        </Button>
                    )}
                    {cancelFailed && <p role="alert">{t("card.decision.Request failed")}</p>}
                </div>
            ) : (
                <p>
                    {t("card.decision.Execution result")}:{" "}
                    {decision.effect_result === null ? t("card.decision.No execution") : JSON.stringify(decision.effect_result)}
                </p>
            )}
            <details>
                <summary>{t("card.decision.Original source and policy")}</summary>
                <dl className="space-y-1 break-all text-sm">
                    <dt>{t("card.decision.Source")}</dt>
                    <dd>
                        {decision.source_kind}: {decision.source_ref}
                    </dd>
                    {hitl && (
                        <>
                            <dt>{t("card.decision.Native approval")}</dt>
                            <dd>{decision.approval_uid ?? t("card.decision.Unavailable")}</dd>
                        </>
                    )}
                    <dt>{t("card.decision.Target revision")}</dt>
                    <dd>{decision.target_revision}</dd>
                    <dt>{t("card.decision.Policy revision")}</dt>
                    <dd>{decision.policy_revision}</dd>
                    <dt>{t("card.decision.Round")}</dt>
                    <dd>{decision.round_id}</dd>
                    <dt>{t("card.decision.Participants")}</dt>
                    <dd>{decision.participant_uids.join(", ")}</dd>
                    <dt>{t("card.decision.Policy")}</dt>
                    <dd>
                        <pre className="whitespace-pre-wrap break-all">{JSON.stringify(decision.policy, null, 2)}</pre>
                    </dd>
                </dl>
            </details>
            {decision.rejections && decision.rejections.length > 0 && (
                <details className="text-sm">
                    <summary>{t("card.decision.Rejection history")}</summary>
                    {decision.rejections.map((entry) => (
                        <p key={entry.comment_uid} className="whitespace-pre-wrap">
                            <time dateTime={entry.responded_at}>{new Date(entry.responded_at).toLocaleString()}</time>
                            {" · "}
                            {entry.reason}
                        </p>
                    ))}
                </details>
            )}
            {poll && <PollDetails poll={poll} />}
            {canRespond && (
                <form
                    className="space-y-2"
                    onSubmit={(event) => {
                        event.preventDefault();
                        if (!confirmed || !choice || locked || (choice === "reject" && !reason.trim())) return;
                        void execute(`/board/${projectUID}/decisions/${decision.uid}/responses`, {
                            round_id: decision.round_id,
                            expected_revision: decision.revision,
                            target_revision: decision.target_revision,
                            policy_revision: decision.policy_revision,
                            choice,
                            ...(choice === "reject" ? { reason: reason.trim() } : {}),
                            ...(poll && choice === "vote" ? { option_uid: optionUID } : {}),
                        });
                    }}
                >
                    <fieldset disabled={locked} className="min-w-0 space-y-2">
                        <legend className="mb-2 text-xs font-medium text-muted-foreground">{t("card.decision.Response")}</legend>
                        {poll?.options.map((option) => (
                            <label key={option.uid} className="flex items-start gap-2">
                                <input
                                    type="radio"
                                    name={`response-${decision.uid}`}
                                    value={option.uid}
                                    checked={choice === "vote" && optionUID === option.uid}
                                    onChange={() => {
                                        setChoice("vote");
                                        setOptionUID(option.uid);
                                        setConfirmed(false);
                                    }}
                                />
                                {option.label}
                            </label>
                        ))}
                        {columnApproval ? (
                            <div className="grid grid-cols-2 gap-2">
                                {(["approve", "reject"] as const).map((value) => (
                                    <label key={value} className="relative min-w-0">
                                        <input
                                            type="radio"
                                            className="peer sr-only"
                                            name={`response-${decision.uid}`}
                                            value={value}
                                            checked={choice === value}
                                            onChange={() => {
                                                setChoice(value);
                                                setConfirmed(false);
                                            }}
                                        />
                                        <span
                                            className={cn(
                                                "flex cursor-pointer items-center justify-center gap-2 rounded-lg border px-3 py-2.5",
                                                "text-sm font-medium hover:bg-muted",
                                                "peer-checked:border-primary peer-checked:bg-primary/10 peer-checked:text-primary",
                                                "peer-focus-visible:ring-2 peer-focus-visible:ring-ring",
                                                "peer-disabled:cursor-not-allowed peer-disabled:opacity-50"
                                            )}
                                        >
                                            <IconComponent icon={value === "approve" ? "check" : "x"} size="4" aria-hidden="true" />
                                            {t(`card.decision.${value}`)}
                                        </span>
                                    </label>
                                ))}
                            </div>
                        ) : (
                            (poll ? ["abstain", "needs_info"] : ["approve", "reject", "abstain", "needs_info"]).map((value) => (
                                <label key={value} className="flex items-start gap-2">
                                    <input
                                        type="radio"
                                        name={`response-${decision.uid}`}
                                        value={value}
                                        checked={choice === value}
                                        onChange={() => {
                                            setChoice(value);
                                            setConfirmed(false);
                                        }}
                                    />
                                    {t(`card.decision.${value}`)}
                                </label>
                            ))
                        )}
                        {choice === "reject" && (
                            <label className="block space-y-1.5 rounded-lg border border-destructive/20 bg-destructive/5 p-3">
                                <span className="text-sm font-medium">{t("card.decision.Rejection reason")}</span>
                                <textarea
                                    className={cn(
                                        "block w-full rounded-md border bg-background px-3 py-2 text-sm",
                                        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                    )}
                                    rows={3}
                                    required
                                    maxLength={4000}
                                    value={reason}
                                    onChange={(event) => {
                                        setReason(event.target.value);
                                        setConfirmed(false);
                                    }}
                                />
                            </label>
                        )}
                        <label className="flex items-start gap-2 text-sm text-muted-foreground">
                            <input
                                className="mt-0.5 accent-primary"
                                type="checkbox"
                                checked={confirmed}
                                onChange={(event) => setConfirmed(event.target.checked)}
                            />
                            {t("card.decision.Confirm response")}
                        </label>
                    </fieldset>
                    <Button
                        type="submit"
                        variant={choice === "reject" ? "destructive" : "default"}
                        disabled={locked || !choice || !confirmed || (choice === "reject" && !reason.trim())}
                    >
                        {t(
                            choice === "reject"
                                ? "card.decision.Confirm rejection"
                                : poll?.my_response && poll.can_change
                                  ? "card.decision.Change response"
                                  : "card.decision.Submit response"
                        )}
                    </Button>
                </form>
            )}
        </article>
    );
}

function PollDetails({ poll }: { poll: NonNullable<Decision["poll"]> }) {
    const [t] = useTranslation();
    const choiceLabel = (response: PollResponse) =>
        response.choice === "vote"
            ? (poll.options.find((option) => option.uid === response.option_uid)?.label ?? response.option_uid)
            : t(`card.decision.${response.choice}`);
    const ballot = (response: PollResponse) => (
        <div className="space-y-1 break-all">
            <p>
                {response.actor_uid}: {choiceLabel(response)}
            </p>
            <p>
                {t("card.decision.Recorded revision", { revision: response.response_revision })} · {new Date(response.responded_at).toLocaleString()}
            </p>
        </div>
    );
    return (
        <div className="space-y-2">
            <p>
                {t("card.decision.Poll phase")}: {t(`card.decision.${poll.phase}`)}
            </p>
            {poll.outcome_reason && (
                <p>
                    {t("card.decision.Reason")}: {t(`card.decision.${poll.outcome_reason}`, { defaultValue: poll.outcome_reason })}
                </p>
            )}
            {poll.tally_visible && poll.winner_option_uid && (
                <p>
                    {t("card.decision.Winner")}:{" "}
                    {poll.options.find((option) => option.uid === poll.winner_option_uid)?.label ?? poll.winner_option_uid}
                </p>
            )}
            {poll.my_response && (
                <div>
                    <h4 className="font-semibold">{t("card.decision.My recorded response")}</h4>
                    {ballot(poll.my_response)}
                </div>
            )}
            {poll.tally_visible && poll.tally ? (
                <div className="space-y-2">
                    <p>{t("card.decision.Participation count", { count: poll.tally.participation_count })}</p>
                    <p>{t("card.decision.Option vote count", { count: poll.tally.vote_count })}</p>
                    <p>{t("card.decision.Abstention count", { count: poll.tally.abstain_count })}</p>
                    <p>{t("card.decision.Needs info count", { count: poll.tally.needs_info_count })}</p>
                    <ul>
                        {poll.options.map((option) => (
                            <li key={option.uid}>
                                {option.label}: {poll.tally!.counts_by_option[option.uid] ?? t("card.decision.Unavailable")}
                            </li>
                        ))}
                    </ul>
                    {poll.responses && (
                        <details>
                            <summary>{t("card.decision.Named ballots")}</summary>
                            <ul className="space-y-2">
                                {poll.responses.map((response) => (
                                    <li key={response.actor_uid}>{ballot(response)}</li>
                                ))}
                            </ul>
                        </details>
                    )}
                </div>
            ) : (
                <p>{t("card.decision.Tally hidden")}</p>
            )}
            <details>
                <summary>{t("card.decision.Poll rules")}</summary>
                <dl className="space-y-1">
                    {Object.entries(poll.settings).map(([rule, value]) => (
                        <div key={rule}>
                            <dt className="font-semibold">{t(`card.decision.${rule}`)}</dt>
                            <dd>{typeof value === "number" ? value : t(`card.decision.rule_${String(value)}`)}</dd>
                        </div>
                    ))}
                </dl>
            </details>
        </div>
    );
}
