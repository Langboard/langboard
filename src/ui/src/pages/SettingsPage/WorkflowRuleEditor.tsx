import { useTranslation } from "react-i18next";
import { AlertCircle, AlertTriangle, ArrowDown, ArrowUp, Filter, Link2, Play, Plus, Trash2, Zap } from "lucide-react";
import Button from "@/components/base/Button";
import Input from "@/components/base/Input";
import { formatNumber } from "@/core/utils/LocaleFormat";
import type { TFunction } from "i18next";
import { CARD_CATEGORIZED_EVENT_TYPES, DomainEventType } from "@/core/events/DomainEventType";
import {
    IWorkflowBotOptions,
    IWorkflowRule,
    TActionKind,
    TConditionKind,
    TNumericConditionKind,
    TWorkflowAction,
    TWorkflowCondition,
    TWorkflowTrigger,
} from "@/controllers/api/settings/workflowStages/useWorkflowStages";

const selectClassName =
    "h-9 w-full min-w-0 rounded-md border border-input bg-background px-3 text-sm text-foreground shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50";

const calloutClassName =
    "rounded-lg border-l-2 border-primary/50 bg-muted/40 px-3 py-2 text-xs leading-relaxed text-muted-foreground break-words";

const workflowEventTypes = Object.values(DomainEventType).filter((event) => event.startsWith("card_") && event !== DomainEventType.CardDeleted);

export const workflowConditionLabels: Record<TConditionKind, string> = {
    stage_residency_seconds: "Stage residency seconds",
    uncompacted_characters: "Compact after characters",
    uncompacted_comments: "Compact after comments",
    uncompacted_turns: "Compact after conversation turns",
    actor_is_not_author: "Actor is not the author",
    has_unfinished_items: "Has unfinished items",
    timers_stopped: "Timers stopped",
    approvals_clear: "Approvals clear",
    dependencies_clear: "Dependencies clear",
};
export const workflowActionLabels: Record<TActionKind, string> = {
    "bot.invoke": "Invoke bot",
    "comments.compact": "Compact comments",
    "card.archive": "Auto archive cards",
    "checkitems.complete": "Complete unchecked items",
    "timers.stop": "Stop running timers",
    "author.notify": "Notify the author when someone else enters this stage",
};
export const workflowEventLabel = (event: string, t: TFunction) => {
    if (event === "stage_entered") return t("settings.Stage entered");
    if (event === "interval") return t("settings.Interval elapsed");
    const category =
        event === DomainEventType.CardCreated
            ? "card"
            : Object.entries(CARD_CATEGORIZED_EVENT_TYPES).find(([, events]) => events.includes(event as DomainEventType))?.[0];
    if (!category) return event;
    return t("settings.Workflow event label", {
        category: t(`botTriggerCondition.${category}.Category`),
        event: t(`botTriggerCondition.${category}.conditions.${event}`),
    });
};
const numeric = (kind: TConditionKind): kind is TNumericConditionKind => kind === "stage_residency_seconds" || kind.startsWith("uncompacted_");
const compact = (kind: TConditionKind) => kind.startsWith("uncompacted_");
const newRule = (): IWorkflowRule => ({
    name: "",
    is_enabled: true,
    trigger: { kind: "stage_entered" },
    condition_match: "all",
    conditions: [],
    actions: [],
});
const newAction = (kind: TActionKind, previous: boolean): TWorkflowAction => {
    const base = { requires_previous_success: previous };
    if (kind === "bot.invoke") return { ...base, kind, executor: { kind: "bot", uid: "" }, config: { bot_uid: "" } };
    if (kind === "card.archive") return { ...base, kind, executor: { kind: "compactor" }, config: { archive_after_seconds: 86400 } };
    if (kind === "comments.compact") return { ...base, kind, executor: { kind: "compactor" }, config: {} };
    return { ...base, kind, executor: { kind: "event_actor" }, config: {} };
};
// Reordering and removal must preserve the predecessor safety invariant.
const orderActions = (actions: TWorkflowAction[]) =>
    actions.map((action, index) => ({
        ...action,
        requires_previous_success:
            index > 0 && (action.requires_previous_success || actions.slice(0, index).some((item) => item.kind === "comments.compact")),
    }));

export const workflowRulesValid = (rules: IWorkflowRule[]) =>
    rules.every((rule) => {
        const hasCompaction = rule.actions.some((action) => action.kind === "comments.compact");
        return (
            rule.name.trim().length > 0 &&
            rule.actions.length > 0 &&
            (rule.trigger.kind !== "event" || workflowEventTypes.includes(rule.trigger.event_type)) &&
            (rule.trigger.kind !== "interval" ||
                (Number.isInteger(rule.trigger.interval_seconds) && rule.trigger.interval_seconds >= 60 && rule.trigger.interval_seconds <= 86400)) &&
            rule.conditions.every((condition) =>
                condition.operator === "gte" ? Number.isInteger(condition.value) && condition.value > 0 : typeof condition.value === "boolean"
            ) &&
            (!hasCompaction ||
                (rule.condition_match === "any" && rule.conditions.length > 0 && rule.conditions.every((condition) => compact(condition.kind))))
        );
    });

export default function WorkflowRuleEditor({
    rules,
    onChange,
    disabled,
    botOptions,
    botOptionsError,
    canReadBots,
}: {
    rules: IWorkflowRule[];
    onChange: (rules: IWorkflowRule[]) => void;
    disabled: boolean;
    botOptions: IWorkflowBotOptions;
    botOptionsError: boolean;
    canReadBots: boolean;
}) {
    const [t, i18n] = useTranslation();
    const position = (index: number) => formatNumber(index + 1, i18n.language);
    const label = (value: string) => t(`settings.${value}`);
    const update = (index: number, fields: Partial<IWorkflowRule>) => onChange(rules.map((rule, i) => (i === index ? { ...rule, ...fields } : rule)));
    const move = <T,>(items: T[], index: number, direction: number) => {
        const next = [...items];
        [next[index], next[index + direction]] = [next[index + direction], next[index]];
        return next;
    };
    return (
        <fieldset disabled={disabled} className="min-w-0 space-y-4 rounded-xl border border-border bg-card/40 p-4">
            <legend className="px-1.5 text-sm font-semibold text-foreground">{label("Workflow rules")}</legend>
            <p className="text-xs leading-relaxed text-muted-foreground break-words">
                {label("Saving does not replay effects on existing cards.")}
            </p>
            {!workflowRulesValid(rules) && (
                <div
                    role="alert"
                    className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
                >
                    <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                    <span className="min-w-0 break-words">
                        {label("Each rule requires a name, an action and valid conditions. Compaction requires at least one positive OR threshold.")}
                    </span>
                </div>
            )}
            {botOptionsError && (
                <div
                    role="status"
                    className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300"
                >
                    <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                    <span className="min-w-0 break-words">{label("Bot options unavailable. Saved bindings are preserved.")}</span>
                </div>
            )}
            {rules.map((rule, ri) => {
                const hasCompaction = rule.actions.some((action) => action.kind === "comments.compact");
                const ruleTitle = t("settings.Rule {{number}}", { number: position(ri) });
                return (
                    <fieldset
                        key={rule.uid ?? ri}
                        className="min-w-0 rounded-xl border border-border bg-card shadow-sm"
                        aria-label={ruleTitle}
                    >
                        <legend className="ml-3 px-1.5 text-xs font-semibold text-muted-foreground">{ruleTitle}</legend>
                        <div className="border-b border-border bg-muted/40 px-4 py-3">
                            <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
                                <label className="block min-w-0 flex-1 space-y-1 text-xs font-medium text-muted-foreground">
                                    {label("Rule name")}
                                    <Input
                                        required
                                        maxLength={100}
                                        className="min-w-0"
                                        value={rule.name}
                                        onChange={(event) => update(ri, { name: event.target.value })}
                                    />
                                </label>
                                <div className="flex flex-wrap items-center justify-between gap-2 sm:justify-end">
                                    <label className="inline-flex h-9 cursor-pointer items-center gap-2 rounded-md border border-input bg-background px-3 text-xs font-medium text-foreground">
                                        <input
                                            type="checkbox"
                                            className="size-4 shrink-0 rounded border-input accent-primary"
                                            checked={rule.is_enabled}
                                            onChange={(event) => update(ri, { is_enabled: event.target.checked })}
                                        />
                                        {label("Rule enabled")}
                                    </label>
                                    <Button
                                        type="button"
                                        variant="outline"
                                        size="sm"
                                        className="h-9 gap-1.5 text-destructive hover:bg-destructive/10 hover:text-destructive"
                                        onClick={() => onChange(rules.filter((_, i) => i !== ri))}
                                    >
                                        <Trash2 className="size-3.5" aria-hidden="true" />
                                        {label("Remove rule")}
                                    </Button>
                                </div>
                            </div>
                        </div>

                        <div className="divide-y divide-border/70">
                            {/* WHEN (Trigger) */}
                            <div className="min-w-0 space-y-3 px-4 py-3.5">
                                <div className="flex items-center gap-2">
                                    <span className="inline-flex items-center gap-1 rounded-md bg-blue-500/10 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-blue-700 dark:text-blue-300">
                                        <Zap className="size-3" aria-hidden="true" />
                                        WHEN
                                    </span>
                                </div>
                                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                    <label className="block min-w-0 space-y-1 text-xs font-medium text-muted-foreground">
                                        {label("Trigger")}
                                        <select
                                            className={selectClassName}
                                            aria-label={label("Trigger")}
                                            value={rule.trigger.kind}
                                            onChange={(event) => {
                                                const kind = event.target.value as TWorkflowTrigger["kind"];
                                                const trigger: TWorkflowTrigger =
                                                    kind === "event"
                                                        ? { kind, event_type: DomainEventType.CardCommentAdded }
                                                        : kind === "interval"
                                                          ? { kind, interval_seconds: 300 }
                                                          : { kind };
                                                update(ri, { trigger });
                                            }}
                                        >
                                            <option value="stage_entered">{label("Stage entered")}</option>
                                            <option value="event">{label("Event occurred")}</option>
                                            <option value="interval">{label("Interval elapsed")}</option>
                                        </select>
                                    </label>
                                    {rule.trigger.kind === "event" && (
                                        <label className="block min-w-0 space-y-1 text-xs font-medium text-muted-foreground">
                                            {label("Event type")}
                                            <select
                                                className={selectClassName}
                                                aria-label={label("Event type")}
                                                value={rule.trigger.event_type}
                                                onChange={(event) =>
                                                    update(ri, {
                                                        trigger: { kind: "event", event_type: event.target.value as DomainEventType },
                                                    })
                                                }
                                            >
                                                {workflowEventTypes.map((value) => (
                                                    <option key={value} value={value}>
                                                        {workflowEventLabel(value, t)}
                                                    </option>
                                                ))}
                                            </select>
                                        </label>
                                    )}
                                    {rule.trigger.kind === "interval" && (
                                        <label className="block min-w-0 space-y-1 text-xs font-medium text-muted-foreground">
                                            {label("Rule interval minutes")}
                                            <Input
                                                type="number"
                                                min={1}
                                                max={1440}
                                                step="any"
                                                required
                                                className="min-w-0"
                                                value={rule.trigger.interval_seconds / 60}
                                                onChange={(event) =>
                                                    update(ri, {
                                                        trigger: { kind: "interval", interval_seconds: Math.round(Number(event.target.value) * 60) },
                                                    })
                                                }
                                            />
                                        </label>
                                    )}
                                </div>
                            </div>

                            {/* IF (Conditions) */}
                            <div className="min-w-0 space-y-3 px-4 py-3.5">
                                <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
                                    <div className="flex min-w-0 flex-1 flex-col gap-2 sm:max-w-xs">
                                        <div className="flex items-center gap-2">
                                            <span className="inline-flex items-center gap-1 rounded-md bg-amber-500/10 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-300">
                                                <Filter className="size-3" aria-hidden="true" />
                                                IF
                                            </span>
                                        </div>
                                        <label className="block min-w-0 space-y-1 text-xs font-medium text-muted-foreground">
                                            {label("Condition match")}
                                            <select
                                                className={selectClassName}
                                                aria-label={label("Condition match")}
                                                value={rule.condition_match}
                                                disabled={hasCompaction}
                                                onChange={(event) => update(ri, { condition_match: event.target.value as "all" | "any" })}
                                            >
                                                <option value="all">{label("All conditions")}</option>
                                                <option value="any">{label("Any condition")}</option>
                                            </select>
                                        </label>
                                    </div>
                                    <Button
                                        type="button"
                                        variant="outline"
                                        size="sm"
                                        className="h-9 gap-1.5 self-start sm:self-end"
                                        onClick={() =>
                                            update(ri, {
                                                conditions: [
                                                    ...rule.conditions,
                                                    hasCompaction
                                                        ? { kind: "uncompacted_characters", operator: "gte", value: 12000 }
                                                        : { kind: "actor_is_not_author", operator: "eq", value: true },
                                                ],
                                            })
                                        }
                                    >
                                        <Plus className="size-3.5" aria-hidden="true" />
                                        {label("Add condition")}
                                    </Button>
                                </div>
                                {rule.conditions.length > 0 && (
                                    <div className="space-y-2">
                                        {rule.conditions.map((condition, ci) => (
                                            <div
                                                key={ci}
                                                className="grid min-w-0 grid-cols-1 items-end gap-2 rounded-lg border border-border/80 bg-muted/20 p-2.5 sm:grid-cols-[1fr_1fr_auto]"
                                            >
                                                <label className="block min-w-0 space-y-1 text-xs font-medium text-muted-foreground">
                                                    {t("settings.Condition type {{number}}", { number: position(ci) })}
                                                    <select
                                                        className={selectClassName}
                                                        aria-label={t("settings.Condition type {{number}}", { number: position(ci) })}
                                                        value={condition.kind}
                                                        onChange={(event) => {
                                                            const kind = event.target.value as TConditionKind;
                                                            const next: TWorkflowCondition = numeric(kind)
                                                                ? { kind, operator: "gte", value: 1 }
                                                                : { kind, operator: "eq", value: true };
                                                            update(ri, {
                                                                conditions: rule.conditions.map((item, i) => (i === ci ? next : item)),
                                                            });
                                                        }}
                                                    >
                                                        {Object.entries(workflowConditionLabels).map(([kind, text]) => (
                                                            <option
                                                                key={kind}
                                                                value={kind}
                                                                disabled={hasCompaction && !compact(kind as TConditionKind)}
                                                            >
                                                                {label(text)}
                                                            </option>
                                                        ))}
                                                    </select>
                                                </label>
                                                <label className="block min-w-0 space-y-1 text-xs font-medium text-muted-foreground">
                                                    {t("settings.Condition value {{number}}", { number: position(ci) })}
                                                    {condition.operator === "gte" ? (
                                                        <Input
                                                            type="number"
                                                            min={1}
                                                            step={1}
                                                            required
                                                            className="min-w-0"
                                                            value={condition.value}
                                                            onChange={(event) =>
                                                                update(ri, {
                                                                    conditions: rule.conditions.map((item, i) =>
                                                                        i === ci ? { ...condition, value: Number(event.target.value) } : item
                                                                    ),
                                                                })
                                                            }
                                                        />
                                                    ) : (
                                                        <select
                                                            className={selectClassName}
                                                            aria-label={t("settings.Condition value {{number}}", { number: position(ci) })}
                                                            value={String(condition.value)}
                                                            onChange={(event) =>
                                                                update(ri, {
                                                                    conditions: rule.conditions.map((item, i) =>
                                                                        i === ci ? { ...condition, value: event.target.value === "true" } : item
                                                                    ),
                                                                })
                                                            }
                                                        >
                                                            <option value="true">{label("Yes")}</option>
                                                            <option value="false">{label("No")}</option>
                                                        </select>
                                                    )}
                                                </label>
                                                <Button
                                                    type="button"
                                                    variant="ghost"
                                                    size="sm"
                                                    className="h-9 gap-1.5 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                                                    onClick={() => update(ri, { conditions: rule.conditions.filter((_, i) => i !== ci) })}
                                                >
                                                    <Trash2 className="size-3.5" aria-hidden="true" />
                                                    {label("Remove condition")}
                                                </Button>
                                            </div>
                                        ))}
                                    </div>
                                )}
                                {hasCompaction && (
                                    <div className={`${calloutClassName} space-y-1.5`}>
                                        <p>
                                            {label(
                                                "Compaction thresholds use OR. Remove a threshold to disable it; " +
                                                    "at least one positive threshold is required. Unrelated conditions belong in a separate rule."
                                            )}
                                        </p>
                                        <p>
                                            {label(
                                                "A conversation turn is a consecutive run of comments by the same actor in creation order. " +
                                                    "Activity events and previous summaries do not count."
                                            )}
                                        </p>
                                    </div>
                                )}
                            </div>

                            {/* THEN (Actions) */}
                            <div className="min-w-0 space-y-3 px-4 py-3.5">
                                <div className="flex items-center gap-2">
                                    <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/10 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-300">
                                        <Play className="size-3" aria-hidden="true" />
                                        THEN
                                    </span>
                                </div>
                                {rule.actions.length > 0 && (
                                    <div className="space-y-2.5">
                                        {rule.actions.map((action, ai) => {
                                            const priorCompact = rule.actions.slice(0, ai).some((item) => item.kind === "comments.compact");
                                            const botUID = action.kind === "bot.invoke" ? action.config.bot_uid : "";
                                            const actionTitle = t("settings.Action {{number}}", { number: position(ai) });
                                            return (
                                                <fieldset
                                                    key={action.uid ?? ai}
                                                    className="min-w-0 space-y-3 rounded-lg border border-border bg-muted/15 p-3"
                                                    aria-label={actionTitle}
                                                >
                                                    <legend className="px-1.5 text-xs font-medium text-muted-foreground">{actionTitle}</legend>
                                                    <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                                                        <div className="flex min-w-0 items-start gap-2.5">
                                                            <span
                                                                aria-hidden="true"
                                                                className="mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-semibold text-primary"
                                                            >
                                                                {position(ai)}
                                                            </span>
                                                            <div className="min-w-0 space-y-1">
                                                                <p className="text-sm font-medium text-foreground break-words">
                                                                    {label(workflowActionLabels[action.kind])}
                                                                </p>
                                                                <div className="flex flex-wrap items-center gap-1.5">
                                                                    <span className="inline-flex items-center rounded-md bg-muted px-2 py-0.5 text-xs text-muted-foreground">
                                                                        {label("Executor")}:{" "}
                                                                        {label(
                                                                            action.executor.kind === "compactor"
                                                                                ? "Dedicated compactor"
                                                                                : action.executor.kind === "bot"
                                                                                  ? "Bot"
                                                                                  : "Event actor"
                                                                        )}
                                                                    </span>
                                                                    {action.requires_previous_success && ai > 0 && (
                                                                        <span
                                                                            aria-hidden="true"
                                                                            className="inline-flex items-center gap-1 rounded-md bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary"
                                                                        >
                                                                            <Link2 className="size-3" />
                                                                            {position(ai - 1)} → {position(ai)}
                                                                        </span>
                                                                    )}
                                                                </div>
                                                            </div>
                                                        </div>
                                                        <div className="flex flex-wrap items-center gap-1.5">
                                                            <Button
                                                                type="button"
                                                                variant="outline"
                                                                size="sm"
                                                                className="h-7 gap-1 px-2 text-xs"
                                                                disabled={ai === 0}
                                                                onClick={() => update(ri, { actions: orderActions(move(rule.actions, ai, -1)) })}
                                                            >
                                                                <ArrowUp className="size-3" aria-hidden="true" />
                                                                {label("Move action up")}
                                                            </Button>
                                                            <Button
                                                                type="button"
                                                                variant="outline"
                                                                size="sm"
                                                                className="h-7 gap-1 px-2 text-xs"
                                                                disabled={ai === rule.actions.length - 1}
                                                                onClick={() => update(ri, { actions: orderActions(move(rule.actions, ai, 1)) })}
                                                            >
                                                                <ArrowDown className="size-3" aria-hidden="true" />
                                                                {label("Move action down")}
                                                            </Button>
                                                            <Button
                                                                type="button"
                                                                variant="outline"
                                                                size="sm"
                                                                className="h-7 gap-1 px-2 text-xs text-destructive hover:bg-destructive/10 hover:text-destructive"
                                                                onClick={() =>
                                                                    update(ri, { actions: orderActions(rule.actions.filter((_, i) => i !== ai)) })
                                                                }
                                                            >
                                                                <Trash2 className="size-3" aria-hidden="true" />
                                                                {label("Remove action")}
                                                            </Button>
                                                        </div>
                                                    </div>

                                                    {action.executor.kind === "compactor" && (
                                                        <p className={calloutClassName}>
                                                            {label(
                                                                "Uses the currently configured dedicated compactor profile and an explicit current board grant. " +
                                                                    "Linking a rule grants no permission."
                                                            )}
                                                        </p>
                                                    )}

                                                    {action.kind === "bot.invoke" && (
                                                        <div className="space-y-3">
                                                            <p className={calloutClassName}>
                                                                {label(
                                                                    "Native bot conditions, scope, active state and frozen state remain independent " +
                                                                        "eligibility checks. Interval actions also require an available card schedule."
                                                                )}
                                                            </p>
                                                            <div
                                                                className={
                                                                    rule.trigger.kind === "interval"
                                                                        ? "grid grid-cols-1 gap-3 sm:grid-cols-2"
                                                                        : "grid grid-cols-1 gap-3"
                                                                }
                                                            >
                                                                <label className="block min-w-0 space-y-1 text-xs font-medium text-muted-foreground">
                                                                    {label("Bot")}
                                                                    <select
                                                                        className={selectClassName}
                                                                        aria-label={label("Bot")}
                                                                        value={botUID}
                                                                        required
                                                                        disabled={!canReadBots || botOptionsError}
                                                                        onChange={(event) => {
                                                                            const uid = event.target.value;
                                                                            const schedule = botOptions.schedules.find(
                                                                                (item) => item.bot_uid === uid && item.is_available
                                                                            );
                                                                            update(ri, {
                                                                                actions: rule.actions.map((item, i) =>
                                                                                    i === ai
                                                                                        ? {
                                                                                              ...action,
                                                                                              executor: { kind: "bot", uid },
                                                                                              config: {
                                                                                                  bot_uid: uid,
                                                                                                  ...(rule.trigger.kind === "interval" && schedule
                                                                                                      ? { schedule_uid: schedule.uid }
                                                                                                      : {}),
                                                                                              },
                                                                                          }
                                                                                        : item
                                                                                ),
                                                                            });
                                                                        }}
                                                                    >
                                                                        <option value="" disabled>
                                                                            {label("Select bot")}
                                                                        </option>
                                                                        {botUID && !botOptions.bots.some((bot) => bot.uid === botUID) && (
                                                                            <option value={botUID} disabled>
                                                                                {botUID} ({label("Unavailable")})
                                                                            </option>
                                                                        )}
                                                                        {botOptions.bots.map((bot) => {
                                                                            const available =
                                                                                rule.trigger.kind === "interval"
                                                                                    ? botOptions.schedules.some(
                                                                                          (item) => item.bot_uid === bot.uid && item.is_available
                                                                                      )
                                                                                    : rule.trigger.kind === "stage_entered"
                                                                                      ? bot.entry_available
                                                                                      : bot.policy_available;
                                                                            return (
                                                                                <option key={bot.uid} value={bot.uid} disabled={!available}>
                                                                                    {bot.name}
                                                                                    {available ? "" : ` (${label("Unavailable")})`}
                                                                                </option>
                                                                            );
                                                                        })}
                                                                    </select>
                                                                </label>
                                                                {rule.trigger.kind === "interval" && (
                                                                    <label className="block min-w-0 space-y-1 text-xs font-medium text-muted-foreground">
                                                                        {label("Card schedule")}
                                                                        <select
                                                                            className={selectClassName}
                                                                            required
                                                                            aria-label={label("Card schedule")}
                                                                            value={action.config.schedule_uid ?? ""}
                                                                            disabled={!canReadBots || botOptionsError}
                                                                            onChange={(event) =>
                                                                                update(ri, {
                                                                                    actions: rule.actions.map((item, i) =>
                                                                                        i === ai
                                                                                            ? {
                                                                                                  ...action,
                                                                                                  config: {
                                                                                                      ...action.config,
                                                                                                      schedule_uid: event.target.value,
                                                                                                  },
                                                                                              }
                                                                                            : item
                                                                                    ),
                                                                                })
                                                                            }
                                                                        >
                                                                            <option value="" disabled>
                                                                                {label("Select an active card schedule")}
                                                                            </option>
                                                                            {action.config.schedule_uid &&
                                                                                !botOptions.schedules.some(
                                                                                    (schedule) =>
                                                                                        schedule.uid === action.config.schedule_uid &&
                                                                                        schedule.bot_uid === botUID
                                                                                ) && (
                                                                                    <option value={action.config.schedule_uid} disabled>
                                                                                        {action.config.schedule_uid} ({label("Unavailable")})
                                                                                    </option>
                                                                                )}
                                                                            {botOptions.schedules
                                                                                .filter((schedule) => schedule.bot_uid === botUID)
                                                                                .map((schedule) => (
                                                                                    <option
                                                                                        key={schedule.uid}
                                                                                        value={schedule.uid}
                                                                                        disabled={!schedule.is_available}
                                                                                    >
                                                                                        {schedule.name}
                                                                                        {schedule.is_available ? "" : ` (${label("Unavailable")})`}
                                                                                    </option>
                                                                                ))}
                                                                        </select>
                                                                    </label>
                                                                )}
                                                            </div>
                                                        </div>
                                                    )}

                                                    {action.kind === "card.archive" && (
                                                        <div className="sm:max-w-xs">
                                                            <label className="block min-w-0 space-y-1 text-xs font-medium text-muted-foreground">
                                                                {label("Archive after hours")}
                                                                <Input
                                                                    type="number"
                                                                    min={0}
                                                                    max={8760}
                                                                    step="any"
                                                                    required
                                                                    className="min-w-0"
                                                                    value={action.config.archive_after_seconds / 3600}
                                                                    onChange={(event) =>
                                                                        update(ri, {
                                                                            actions: rule.actions.map((item, i) =>
                                                                                i === ai
                                                                                    ? {
                                                                                          ...action,
                                                                                          config: {
                                                                                              archive_after_seconds: Math.round(
                                                                                                  Number(event.target.value) * 3600
                                                                                              ),
                                                                                          },
                                                                                      }
                                                                                    : item
                                                                            ),
                                                                        })
                                                                    }
                                                                />
                                                            </label>
                                                        </div>
                                                    )}

                                                    <div className="border-t border-border/60 pt-2.5">
                                                        <label className="inline-flex items-center gap-2 text-xs font-medium text-muted-foreground">
                                                            <input
                                                                type="checkbox"
                                                                className="size-4 shrink-0 rounded border-input accent-primary"
                                                                checked={action.requires_previous_success}
                                                                disabled={ai === 0 || priorCompact}
                                                                onChange={(event) =>
                                                                    update(ri, {
                                                                        actions: rule.actions.map((item, i) =>
                                                                            i === ai
                                                                                ? { ...item, requires_previous_success: event.target.checked }
                                                                                : item
                                                                        ),
                                                                    })
                                                                }
                                                            />
                                                            {label("Require previous action success")}
                                                        </label>
                                                    </div>
                                                </fieldset>
                                            );
                                        })}
                                    </div>
                                )}

                                <div className="rounded-lg border border-dashed border-border bg-muted/20 p-3">
                                    <label className="block min-w-0 space-y-1 text-xs font-medium text-muted-foreground">
                                        {label("Add action")}
                                        <select
                                            className={selectClassName}
                                            aria-label={label("Add action")}
                                            value=""
                                            onChange={(event) => {
                                                const kind = event.target.value as TActionKind;
                                                if (!kind) return;
                                                update(ri, {
                                                    actions: [...rule.actions, newAction(kind, rule.actions.length > 0 && hasCompaction)],
                                                    ...(kind === "comments.compact"
                                                        ? {
                                                              condition_match: "any",
                                                              conditions: rule.conditions.filter((item) => compact(item.kind)).length
                                                                  ? rule.conditions.filter((item) => compact(item.kind))
                                                                  : [{ kind: "uncompacted_characters", operator: "gte", value: 12000 }],
                                                          }
                                                        : {}),
                                                });
                                            }}
                                        >
                                            <option value="">{label("Select action")}</option>
                                            {Object.entries(workflowActionLabels).map(([kind, text]) => (
                                                <option
                                                    key={kind}
                                                    value={kind}
                                                    disabled={
                                                        (kind === "bot.invoke" && (!canReadBots || botOptionsError)) ||
                                                        (kind === "comments.compact" && rule.conditions.some((condition) => !compact(condition.kind)))
                                                    }
                                                >
                                                    {label(text)}
                                                </option>
                                            ))}
                                        </select>
                                    </label>
                                </div>
                            </div>
                        </div>
                    </fieldset>
                );
            })}
            <Button
                type="button"
                variant="outline"
                className="w-full gap-1.5 border-dashed sm:w-auto"
                onClick={() => onChange([...rules, newRule()])}
            >
                <Plus className="size-4" aria-hidden="true" />
                {label("Add rule")}
            </Button>
        </fieldset>
    );
}
