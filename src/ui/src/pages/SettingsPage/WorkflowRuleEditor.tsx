import { useState } from "react";
import { useTranslation } from "react-i18next";
import {
    AlertCircle,
    AlertTriangle,
    ArrowDown,
    ArrowUp,
    ChevronDown,
    ChevronRight,
    Clock,
    Filter,
    Link2,
    Play,
    Plus,
    RotateCcw,
    SlidersHorizontal,
    Sparkles,
    Trash2,
    Zap,
} from "lucide-react";
import Button from "@/components/base/Button";
import Input from "@/components/base/Input";
import { formatNumber } from "@/core/utils/LocaleFormat";
import type { TFunction } from "i18next";
import { CARD_CATEGORIZED_EVENT_TYPES, DomainEventType } from "@/core/events/DomainEventType";
import {
    IWorkflowBotOptions,
    IWorkflowRule,
    IWorkflowRuleCatalog,
    IWorkflowRulePreset,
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

const workflowEventTypes = Object.values(DomainEventType).filter(
    (event) => event.startsWith("card_") && event !== DomainEventType.CardDeleted
);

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
    "stakeholders.notify": "Notify author and subscribers",
    "card.complete": "Auto-complete card",
    "comments.compact": "Compact comments",
    "card.archive": "Auto archive cards",
    "author.notify": "Notify the author when someone else enters this stage",
    "checkitems.complete": "Complete unchecked items",
    "timers.stop": "Stop running timers",
    "bot.invoke": "Invoke bot",
};

const ACTION_FALLBACK_KO: Record<TActionKind, string> = {
    "stakeholders.notify": "작성자 및 구독자에게 알림",
    "card.complete": "카드 자동 완료 처리",
    "comments.compact": "댓글 자동 압축",
    "card.archive": "카드 자동 아카이브",
    "author.notify": "작성자에게 알림",
    "checkitems.complete": "미완료 체크항목 완료",
    "timers.stop": "실행 중인 타이머 정지",
    "bot.invoke": "봇 실행",
};

const CONDITION_FALLBACK_KO: Record<TConditionKind, string> = {
    stage_residency_seconds: "단계 체류 시간",
    uncompacted_characters: "미압축 글자 수",
    uncompacted_comments: "미압축 댓글 수",
    uncompacted_turns: "미압축 대화 턴 수",
    actor_is_not_author: "실행자가 작성자가 아님",
    has_unfinished_items: "미완료 체크항목 있음",
    timers_stopped: "타이머가 정지됨",
    approvals_clear: "승인 완료됨",
    dependencies_clear: "선행 의존성 없음",
};

export const workflowEventLabel = (event: string, t: TFunction) => {
    if (event === "stage_entered") return t("settings.Stage entered");
    if (event === "interval") return t("settings.Interval elapsed");
    const category =
        event === DomainEventType.CardCreated
            ? "card"
            : Object.entries(CARD_CATEGORIZED_EVENT_TYPES).find(([, events]) =>
                  events.includes(event as DomainEventType)
              )?.[0];
    if (!category) return event;
    return t("settings.Workflow event label", {
        category: t(`botTriggerCondition.${category}.Category`),
        event: t(`botTriggerCondition.${category}.conditions.${event}`),
    });
};

type TDurationUnit = "minutes" | "hours" | "days";
const UNIT_SECONDS: Record<TDurationUnit, number> = {
    minutes: 60,
    hours: 3600,
    days: 86400,
};

function decomposeDuration(seconds: number): { amount: number; unit: TDurationUnit } {
    if (seconds > 0 && seconds % 86400 === 0) return { amount: seconds / 86400, unit: "days" };
    if (seconds > 0 && seconds % 3600 === 0) return { amount: seconds / 3600, unit: "hours" };
    if (seconds > 0 && seconds % 60 === 0) return { amount: seconds / 60, unit: "minutes" };
    if (seconds >= 86400) return { amount: Math.max(1, Math.round(seconds / 86400)), unit: "days" };
    if (seconds >= 3600) return { amount: Math.max(1, Math.round(seconds / 3600)), unit: "hours" };
    return { amount: Math.max(0, Math.round(seconds / 60)), unit: "minutes" };
}

function formatDurationHuman(seconds: number, isKo: boolean): string {
    if (seconds <= 0) return isKo ? "즉시" : "immediately";
    const { amount, unit } = decomposeDuration(seconds);
    if (isKo) {
        if (unit === "days") return `${amount}일`;
        if (unit === "hours") return `${amount}시간`;
        return `${amount}분`;
    }
    const singular = unit.slice(0, -1);
    return `${amount} ${amount === 1 ? singular : unit}`;
}

function DurationInput({
    seconds,
    minSeconds = 60,
    maxSeconds = 31536000,
    disabled,
    compact = false,
    isKo,
    onChange,
    ariaLabel,
}: {
    seconds: number;
    minSeconds?: number;
    maxSeconds?: number;
    disabled?: boolean;
    compact?: boolean;
    isKo: boolean;
    onChange: (nextSeconds: number) => void;
    ariaLabel: string;
}) {
    const initial = decomposeDuration(seconds);
    const [unit, setUnit] = useState<TDurationUnit>(initial.unit);
    const currentAmount = seconds === 0 ? 0 : Math.max(minSeconds === 0 ? 0 : 1, Math.round(seconds / UNIT_SECONDS[unit]));

    return (
        <div className={`inline-flex items-center gap-1.5 ${compact ? "" : "w-full"}`}>
            <Input
                type="number"
                aria-label={ariaLabel}
                min={minSeconds === 0 ? 0 : 1}
                max={Math.floor(maxSeconds / UNIT_SECONDS[unit])}
                step={1}
                disabled={disabled}
                className={compact ? "h-8 w-16 px-2 text-center text-xs" : "h-9 min-w-0 flex-1"}
                value={currentAmount}
                onChange={(event) => {
                    const raw = Number(event.target.value);
                    if (!Number.isFinite(raw)) return;
                    const clamped = Math.max(minSeconds, Math.min(maxSeconds, Math.round(raw) * UNIT_SECONDS[unit]));
                    onChange(clamped);
                }}
            />
            <select
                aria-label={`${ariaLabel} unit`}
                disabled={disabled}
                value={unit}
                className={
                    compact
                        ? "h-8 rounded-md border border-input bg-background px-2 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        : "h-9 w-24 shrink-0 rounded-md border border-input bg-background px-2.5 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                }
                onChange={(event) => {
                    const nextUnit = event.target.value as TDurationUnit;
                    setUnit(nextUnit);
                    const nextSeconds = Math.max(
                        minSeconds,
                        Math.min(maxSeconds, Math.max(minSeconds === 0 ? 0 : 1, currentAmount) * UNIT_SECONDS[nextUnit])
                    );
                    onChange(nextSeconds);
                }}
            >
                <option value="minutes">{isKo ? "분" : "min"}</option>
                <option value="hours">{isKo ? "시간" : "hr"}</option>
                <option value="days">{isKo ? "일" : "days"}</option>
            </select>
        </div>
    );
}

const numeric = (kind: TConditionKind): kind is TNumericConditionKind =>
    kind === "stage_residency_seconds" || kind.startsWith("uncompacted_");
const compactCond = (kind: TConditionKind) => kind.startsWith("uncompacted_");
const isStrictCompaction = (rule: IWorkflowRule) =>
    rule.actions.some((action) => action.kind === "comments.compact" && !action.config?.best_effort);

const newRule = (): IWorkflowRule => ({
    name: "",
    is_enabled: true,
    trigger: { kind: "interval", interval_seconds: 3600 },
    condition_match: "all",
    conditions: [{ kind: "stage_residency_seconds", operator: "gte", value: 86400 }],
    actions: [
        {
            kind: "stakeholders.notify",
            executor: { kind: "system" },
            config: { include_author: true, include_subscribers: true },
            requires_previous_success: false,
        },
    ],
});

const newAction = (kind: TActionKind, previous: boolean, triggerKind: TWorkflowTrigger["kind"]): TWorkflowAction => {
    const base = { requires_previous_success: previous };
    if (kind === "bot.invoke") return { ...base, kind, executor: { kind: "bot", uid: "" }, config: { bot_uid: "" } };
    if (kind === "card.archive") {
        return {
            ...base,
            kind,
            executor: { kind: "system" },
            config: { archive_after_seconds: 0, require_verification: false },
        };
    }
    if (kind === "comments.compact") {
        return { ...base, kind, executor: { kind: "compactor" }, config: { best_effort: true } };
    }
    if (kind === "stakeholders.notify") {
        return {
            ...base,
            kind,
            executor: { kind: triggerKind === "interval" ? "system" : "system" },
            config: { include_author: true, include_subscribers: true },
        };
    }
    if (kind === "card.complete") {
        return {
            ...base,
            kind,
            executor: { kind: "system" },
            config: { move_to_closed_stage: true, complete_checkitems: true },
        };
    }
    return { ...base, kind, executor: { kind: "event_actor" }, config: {} };
};

const orderActions = (actions: TWorkflowAction[]) =>
    actions.map((action, index) => ({
        ...action,
        requires_previous_success:
            index > 0 &&
            (action.requires_previous_success ||
                actions.slice(0, index).some((item) => item.kind === "comments.compact" && !item.config?.best_effort)),
    }));

export const workflowRulesValid = (rules: IWorkflowRule[]) =>
    rules.every((rule) => {
        const strictCompact = isStrictCompaction(rule);
        return (
            rule.name.trim().length > 0 &&
            rule.actions.length > 0 &&
            (rule.trigger.kind !== "event" || workflowEventTypes.includes(rule.trigger.event_type)) &&
            (rule.trigger.kind !== "interval" ||
                (Number.isInteger(rule.trigger.interval_seconds) &&
                    rule.trigger.interval_seconds >= 60 &&
                    rule.trigger.interval_seconds <= 86400)) &&
            rule.conditions.every((condition) =>
                condition.operator === "gte"
                    ? Number.isInteger(condition.value) && condition.value > 0
                    : typeof condition.value === "boolean"
            ) &&
            rule.actions.every((action) => {
                if (action.kind === "stakeholders.notify") {
                    const includeAuthor = action.config?.include_author ?? true;
                    const includeSubscribers = action.config?.include_subscribers ?? true;
                    return includeAuthor || includeSubscribers;
                }
                if (action.kind === "bot.invoke") {
                    return Boolean(action.config.bot_uid);
                }
                if (action.kind === "card.archive") {
                    return (
                        Number.isInteger(action.config.archive_after_seconds) &&
                        action.config.archive_after_seconds >= 0 &&
                        action.config.archive_after_seconds <= 31536000
                    );
                }
                return true;
            }) &&
            (!strictCompact ||
                (rule.condition_match === "any" &&
                    rule.conditions.length > 0 &&
                    rule.conditions.every((condition) => compactCond(condition.kind))))
        );
    });

function summarizeRule(rule: IWorkflowRule, stageName: string, isKo: boolean, t: TFunction): string {
    const residency = rule.conditions.find((c) => c.kind === "stage_residency_seconds");
    let whenPart = "";
    if (rule.trigger.kind === "interval" && residency && residency.operator === "gte") {
        const dur = formatDurationHuman(residency.value, isKo);
        whenPart = isKo
            ? `${stageName || "이 단계"}에 ${dur} 이상 머물면`
            : `After ${dur} in ${stageName || "this stage"}`;
    } else if (rule.trigger.kind === "stage_entered") {
        whenPart = isKo ? `${stageName || "이 단계"}로 진입하면` : `When entering ${stageName || "this stage"}`;
    } else if (rule.trigger.kind === "event") {
        whenPart = workflowEventLabel(rule.trigger.event_type, t);
    } else {
        const every = formatDurationHuman(rule.trigger.interval_seconds, isKo);
        whenPart = isKo ? `${every}마다 조건 확인 후` : `Every ${every}`;
    }

    const actionParts = rule.actions.map((action) => {
        if (action.kind === "stakeholders.notify") {
            const incA = action.config?.include_author ?? true;
            const incS = action.config?.include_subscribers ?? true;
            if (isKo) {
                if (incA && incS) return "작성자·구독자 알림";
                return incA ? "작성자 알림" : "구독자 알림";
            }
            if (incA && incS) return "notify author & subscribers";
            return incA ? "notify author" : "notify subscribers";
        }
        if (action.kind === "card.complete") {
            const move = action.config?.move_to_closed_stage ?? true;
            return isKo ? (move ? "완료 칼럼 이동 및 완료" : "완료 처리") : move ? "move to Closed & complete" : "mark completed";
        }
        if (action.kind === "comments.compact") {
            return isKo
                ? action.config?.best_effort
                    ? "댓글 압축(미설정 시 건너뜀)"
                    : "댓글 압축"
                : action.config?.best_effort
                  ? "compact comments (best-effort)"
                  : "compact comments";
        }
        if (action.kind === "card.archive") {
            return isKo ? "자동 아카이브" : "auto-archive";
        }
        return isKo ? ACTION_FALLBACK_KO[action.kind] : workflowActionLabels[action.kind];
    });

    if (actionParts.length === 0) return whenPart;
    return `${whenPart} → ${actionParts.join(" → ")}`;
}

export default function WorkflowRuleEditor({
    rules,
    onChange,
    disabled,
    botOptions,
    botOptionsError,
    canReadBots,
    stageKey,
    stageName,
    catalog,
}: {
    rules: IWorkflowRule[];
    onChange: (rules: IWorkflowRule[]) => void;
    disabled: boolean;
    botOptions: IWorkflowBotOptions;
    botOptionsError: boolean;
    canReadBots: boolean;
    stageKey?: string;
    stageName?: string;
    catalog?: IWorkflowRuleCatalog | null;
}) {
    const [t, i18n] = useTranslation();
    const isKo = (i18n.resolvedLanguage ?? i18n.language ?? "ko").toLowerCase().startsWith("ko");
    const langKey = isKo ? "ko" : "en";
    const [expandedIndices, setExpandedIndices] = useState<Record<number, boolean>>({});
    const [advancedIndices, setAdvancedIndices] = useState<Record<number, boolean>>({});
    const [presetPickerOpen, setPresetPickerOpen] = useState(false);

    const position = (index: number) => formatNumber(index + 1, i18n.language);
    const label = (value: string) => {
        const key = `settings.${value}`;
        const translated = t(key);
        return translated === key ? value : translated;
    };
    const actionLabel = (kind: TActionKind) => {
        if (isKo) return ACTION_FALLBACK_KO[kind];
        return label(workflowActionLabels[kind]);
    };
    const conditionLabel = (kind: TConditionKind) => {
        if (isKo) return CONDITION_FALLBACK_KO[kind];
        return label(workflowConditionLabels[kind]);
    };

    const update = (index: number, fields: Partial<IWorkflowRule>) =>
        onChange(rules.map((rule, i) => (i === index ? { ...rule, ...fields } : rule)));

    const move = <T,>(items: T[], index: number, direction: number) => {
        const next = [...items];
        [next[index], next[index + direction]] = [next[index + direction], next[index]];
        return next;
    };

    const toggleExpanded = (index: number) =>
        setExpandedIndices((prev) => ({ ...prev, [index]: !prev[index] }));

    const toggleAdvanced = (index: number) =>
        setAdvancedIndices((prev) => ({ ...prev, [index]: !prev[index] }));

    const stageDefaults = (stageKey && catalog?.stage_defaults?.[stageKey]) || [];
    const sortedPresets: IWorkflowRulePreset[] = [...(catalog?.presets ?? [])].sort((a, b) => {
        const aRec = stageKey && a.recommended_stages.includes(stageKey) ? 0 : 1;
        const bRec = stageKey && b.recommended_stages.includes(stageKey) ? 0 : 1;
        return aRec - bRec;
    });

    const addPreset = (preset: IWorkflowRulePreset) => {
        const cloned = structuredClone(preset.rule);
        cloned.name = preset.name[langKey] || preset.name.en || cloned.name;
        const nextIndex = rules.length;
        onChange([...rules, cloned]);
        setExpandedIndices((prev) => ({ ...prev, [nextIndex]: false }));
        setPresetPickerOpen(false);
    };

    const restoreDefaults = () => {
        if (!stageDefaults.length) return;
        onChange(structuredClone(stageDefaults));
        setExpandedIndices({});
        setAdvancedIndices({});
    };

    const actionOptions: TActionKind[] = [
        "stakeholders.notify",
        "card.complete",
        "comments.compact",
        "card.archive",
        "author.notify",
        "checkitems.complete",
        "timers.stop",
        "bot.invoke",
    ];

    return (
        <fieldset disabled={disabled} className="min-w-0 space-y-4 rounded-xl border border-border bg-card/40 p-4">
            <legend className="px-1.5 text-sm font-semibold text-foreground">{label("Workflow rules")}</legend>

            <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs leading-relaxed text-muted-foreground break-words">
                    {label("Saving does not replay effects on existing cards.")}
                </p>
                {stageDefaults.length > 0 && (
                    <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-8 gap-1.5 text-xs"
                        onClick={restoreDefaults}
                    >
                        <RotateCcw className="size-3.5" aria-hidden="true" />
                        {isKo ? "기본값 불러오기" : "Restore defaults"}
                    </Button>
                )}
            </div>

            {!workflowRulesValid(rules) && (
                <div
                    role="alert"
                    className="flex items-start gap-2 rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive"
                >
                    <AlertCircle className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
                    <span className="min-w-0 break-words">
                        {isKo
                            ? "각 규칙에는 이름, 1개 이상의 동작, 올바른 조건이 필요합니다."
                            : label(
                                  "Each rule requires a name, an action and valid conditions. Compaction requires at least one positive OR threshold."
                              )}
                    </span>
                </div>
            )}

            {botOptionsError && (
                <div
                    role="status"
                    className="flex items-start gap-2 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-700 dark:text-amber-300"
                >
                    <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                    <span className="min-w-0 break-words">
                        {label("Bot options unavailable. Saved bindings are preserved.")}
                    </span>
                </div>
            )}

            {rules.length === 0 ? (
                <div className="rounded-xl border border-dashed border-border/80 bg-muted/20 px-4 py-6 text-center">
                    <p className="text-sm font-medium text-foreground">
                        {isKo ? "설정된 자동화 규칙이 없습니다." : "No workflow rules configured yet."}
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">
                        {isKo
                            ? "아래 '추천 규칙 추가'로 자주 쓰는 정책을 바로 적용하거나 직접 규칙을 만들 수 있습니다."
                            : "Pick a recommended preset below or add a custom rule."}
                    </p>
                </div>
            ) : (
                <div className="space-y-3">
                    {rules.map((rule, ri) => {
                        const isExpanded = Boolean(expandedIndices[ri]);
                        const isAdvanced = Boolean(advancedIndices[ri]);
                        const strictCompact = isStrictCompaction(rule);
                        const residencyIdx = rule.conditions.findIndex((c) => c.kind === "stage_residency_seconds");
                        const residencyCond = residencyIdx >= 0 ? rule.conditions[residencyIdx] : null;
                        const summary = summarizeRule(rule, stageName ?? "", isKo, t);
                        const ruleTitle = rule.name.trim() || t("settings.Rule {{number}}", { number: position(ri) });

                        return (
                            <div
                                key={rule.uid ?? ri}
                                role="group"
                                aria-label={t("settings.Rule {{number}}", { number: position(ri) })}
                                className={`min-w-0 overflow-hidden rounded-xl border transition-colors ${
                                    rule.is_enabled
                                        ? "border-border bg-card shadow-sm"
                                        : "border-border/60 bg-muted/25 opacity-75"
                                }`}
                            >
                                {/* Rule Summary Header */}
                                <div className="flex flex-col gap-2.5 px-4 py-3">
                                    <div className="flex items-start justify-between gap-2">
                                        <div className="flex min-w-0 flex-1 items-start gap-2.5">
                                            <button
                                                type="button"
                                                role="switch"
                                                aria-checked={rule.is_enabled}
                                                aria-label={isKo ? `${ruleTitle} 활성화` : `Enable ${ruleTitle}`}
                                                onClick={() => update(ri, { is_enabled: !rule.is_enabled })}
                                                className={`mt-0.5 inline-flex h-5 w-9 shrink-0 cursor-pointer items-center rounded-full border-2 border-transparent transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring ${
                                                    rule.is_enabled ? "bg-primary" : "bg-muted-foreground/30"
                                                }`}
                                            >
                                                <span
                                                    className={`pointer-events-none block size-4 rounded-full bg-background shadow-sm transition-transform ${
                                                        rule.is_enabled ? "translate-x-4" : "translate-x-0"
                                                    }`}
                                                />
                                            </button>
                                            <div className="min-w-0 flex-1">
                                                <p className="text-sm font-semibold leading-snug text-foreground break-words">
                                                    {ruleTitle}
                                                </p>
                                                <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground break-words">
                                                    {summary}
                                                </p>
                                            </div>
                                        </div>
                                        <div className="flex shrink-0 items-center gap-1">
                                            <Button
                                                type="button"
                                                variant="ghost"
                                                size="sm"
                                                className="h-8 gap-1 px-2 text-xs text-muted-foreground hover:text-foreground"
                                                onClick={() => toggleExpanded(ri)}
                                            >
                                                {isExpanded ? (
                                                    <ChevronDown className="size-3.5" aria-hidden="true" />
                                                ) : (
                                                    <ChevronRight className="size-3.5" aria-hidden="true" />
                                                )}
                                                {isKo ? (isExpanded ? "접기" : "편집") : isExpanded ? "Collapse" : "Edit"}
                                            </Button>
                                            <Button
                                                type="button"
                                                variant="ghost"
                                                size="sm"
                                                aria-label={label("Remove rule")}
                                                className="h-8 w-8 p-0 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                                                onClick={() => onChange(rules.filter((_, i) => i !== ri))}
                                            >
                                                <Trash2 className="size-3.5" aria-hidden="true" />
                                            </Button>
                                        </div>
                                    </div>

                                    {/* Inline Quick Duration Bar when collapsed & residency condition exists */}
                                    {!isExpanded && residencyCond && residencyCond.operator === "gte" && (
                                        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border/60 bg-muted/30 px-3 py-1.5 text-xs text-muted-foreground">
                                            <Clock className="size-3.5 shrink-0 text-primary" aria-hidden="true" />
                                            <span>{isKo ? "기준 체류 시간:" : "Stay duration:"}</span>
                                            <DurationInput
                                                seconds={residencyCond.value}
                                                minSeconds={60}
                                                disabled={disabled}
                                                compact
                                                isKo={isKo}
                                                ariaLabel={isKo ? "기준 체류 시간" : "Stay duration"}
                                                onChange={(nextSeconds) =>
                                                    update(ri, {
                                                        conditions: rule.conditions.map((c, ci) =>
                                                            ci === residencyIdx ? { ...residencyCond, value: nextSeconds } : c
                                                        ),
                                                    })
                                                }
                                            />
                                            <span>{isKo ? "이상" : "or more"}</span>
                                        </div>
                                    )}
                                </div>

                                {/* Expanded Detail Editor */}
                                {isExpanded && (
                                    <div className="divide-y divide-border/70 border-t border-border/80 bg-background/50">
                                        {/* Rule Name */}
                                        <div className="px-4 py-3">
                                            <label className="block space-y-1 text-xs font-medium text-muted-foreground">
                                                <span>{label("Rule name")}</span>
                                                <Input
                                                    required
                                                    maxLength={100}
                                                    placeholder={isKo ? "예: 검토 2일 경과 시 알림" : "e.g. Notify after 2 days"}
                                                    value={rule.name}
                                                    onChange={(event) => update(ri, { name: event.target.value })}
                                                />
                                            </label>
                                        </div>

                                        {/* WHEN */}
                                        <div className="space-y-3 px-4 py-3">
                                            <div className="flex items-center gap-2">
                                                <span className="inline-flex items-center gap-1 rounded-md bg-blue-500/10 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-blue-700 dark:text-blue-300">
                                                    <Zap className="size-3" aria-hidden="true" />
                                                    {isKo ? "언제 (WHEN)" : "WHEN"}
                                                </span>
                                            </div>
                                            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                                <label className="block min-w-0 space-y-1 text-xs font-medium text-muted-foreground">
                                                    <span>{isKo ? "실행 시점" : label("Trigger")}</span>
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
                                                                      ? { kind, interval_seconds: 3600 }
                                                                      : { kind };
                                                            update(ri, { trigger });
                                                        }}
                                                    >
                                                        <option value="interval">
                                                            {isKo ? "일정 시간 머물 때 (주기 확인)" : label("Interval elapsed")}
                                                        </option>
                                                        <option value="stage_entered">
                                                            {isKo ? "이 단계로 진입할 때" : label("Stage entered")}
                                                        </option>
                                                        <option value="event">
                                                            {isKo ? "특정 카드 이벤트 발생 시" : label("Event occurred")}
                                                        </option>
                                                    </select>
                                                </label>
                                                {rule.trigger.kind === "event" && (
                                                    <label className="block min-w-0 space-y-1 text-xs font-medium text-muted-foreground">
                                                        <span>{label("Event type")}</span>
                                                        <select
                                                            className={selectClassName}
                                                            aria-label={label("Event type")}
                                                            value={rule.trigger.event_type}
                                                            onChange={(event) =>
                                                                update(ri, {
                                                                    trigger: {
                                                                        kind: "event",
                                                                        event_type: event.target.value as DomainEventType,
                                                                    },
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
                                            </div>
                                        </div>

                                        {/* IF (Conditions) */}
                                        <div className="space-y-3 px-4 py-3">
                                            <div className="flex flex-wrap items-center justify-between gap-2">
                                                <span className="inline-flex items-center gap-1 rounded-md bg-amber-500/10 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-300">
                                                    <Filter className="size-3" aria-hidden="true" />
                                                    {isKo ? "조건 (IF)" : "IF"}
                                                </span>
                                                <Button
                                                    type="button"
                                                    variant="outline"
                                                    size="sm"
                                                    className="h-7 gap-1 px-2.5 text-xs"
                                                    onClick={() =>
                                                        update(ri, {
                                                            conditions: [
                                                                ...rule.conditions,
                                                                strictCompact
                                                                    ? {
                                                                          kind: "uncompacted_characters",
                                                                          operator: "gte",
                                                                          value: 12000,
                                                                      }
                                                                    : {
                                                                          kind: "stage_residency_seconds",
                                                                          operator: "gte",
                                                                          value: 86400,
                                                                      },
                                                            ],
                                                        })
                                                    }
                                                >
                                                    <Plus className="size-3" aria-hidden="true" />
                                                    {isKo ? "조건 추가" : label("Add condition")}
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
                                                                <span>{isKo ? "조건 항목" : "Condition"}</span>
                                                                <select
                                                                    className={selectClassName}
                                                                    aria-label={t("settings.Condition type {{number}}", { number: position(ci) })}
                                                                    value={condition.kind}
                                                                    onChange={(event) => {
                                                                        const kind = event.target.value as TConditionKind;
                                                                        const next: TWorkflowCondition = numeric(kind)
                                                                            ? {
                                                                                  kind,
                                                                                  operator: "gte",
                                                                                  value:
                                                                                      kind === "stage_residency_seconds"
                                                                                          ? 86400
                                                                                          : 10,
                                                                              }
                                                                            : { kind, operator: "eq", value: true };
                                                                        update(ri, {
                                                                            conditions: rule.conditions.map((item, i) =>
                                                                                i === ci ? next : item
                                                                            ),
                                                                        });
                                                                    }}
                                                                >
                                                                    {(Object.keys(workflowConditionLabels) as TConditionKind[]).map(
                                                                        (kind) => (
                                                                            <option
                                                                                key={kind}
                                                                                value={kind}
                                                                                disabled={strictCompact && !compactCond(kind)}
                                                                            >
                                                                                {conditionLabel(kind)}
                                                                            </option>
                                                                        )
                                                                    )}
                                                                </select>
                                                            </label>

                                                            <div className="block min-w-0 space-y-1 text-xs font-medium text-muted-foreground">
                                                                <span>{isKo ? "기준값" : "Threshold"}</span>
                                                                {condition.kind === "stage_residency_seconds" &&
                                                                condition.operator === "gte" ? (
                                                                    <DurationInput
                                                                        seconds={condition.value}
                                                                        minSeconds={60}
                                                                        disabled={disabled}
                                                                        isKo={isKo}
                                                                        ariaLabel={isKo ? "단계 체류 시간" : "Stage residency"}
                                                                        onChange={(nextSeconds) =>
                                                                            update(ri, {
                                                                                conditions: rule.conditions.map((item, i) =>
                                                                                    i === ci
                                                                                        ? { ...condition, value: nextSeconds }
                                                                                        : item
                                                                                ),
                                                                            })
                                                                        }
                                                                    />
                                                                ) : condition.operator === "gte" ? (
                                                                    <Input
                                                                        type="number"
                                                                        min={1}
                                                                        step={1}
                                                                        required
                                                                        aria-label={t("settings.Condition value {{number}}", { number: position(ci) })}
                                                                        value={condition.value}
                                                                        onChange={(event) =>
                                                                            update(ri, {
                                                                                conditions: rule.conditions.map((item, i) =>
                                                                                    i === ci
                                                                                        ? {
                                                                                              ...condition,
                                                                                              value: Number(event.target.value),
                                                                                          }
                                                                                        : item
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
                                                                                    i === ci
                                                                                        ? {
                                                                                              ...condition,
                                                                                              value: event.target.value === "true",
                                                                                          }
                                                                                        : item
                                                                                ),
                                                                            })
                                                                        }
                                                                    >
                                                                        <option value="true">{label("Yes")}</option>
                                                                        <option value="false">{label("No")}</option>
                                                                    </select>
                                                                )}
                                                            </div>

                                                            <Button
                                                                type="button"
                                                                variant="ghost"
                                                                size="sm"
                                                                aria-label={label("Remove condition")}
                                                                className="h-9 w-9 p-0 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                                                                onClick={() =>
                                                                    update(ri, {
                                                                        conditions: rule.conditions.filter((_, i) => i !== ci),
                                                                    })
                                                                }
                                                            >
                                                                <Trash2 className="size-3.5" aria-hidden="true" />
                                                            </Button>
                                                        </div>
                                                    ))}
                                                </div>
                                            )}
                                        </div>

                                        {/* THEN (Actions) */}
                                        <div className="space-y-3 px-4 py-3">
                                            <div className="flex items-center justify-between gap-2">
                                                <span className="inline-flex items-center gap-1 rounded-md bg-emerald-500/10 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-emerald-700 dark:text-emerald-300">
                                                    <Play className="size-3" aria-hidden="true" />
                                                    {isKo ? "실행 동작 (THEN)" : "THEN"}
                                                </span>
                                            </div>

                                            {rule.actions.length > 0 && (
                                                <div className="space-y-2.5">
                                                    {rule.actions.map((action, ai) => {
                                                        const botUID = action.kind === "bot.invoke" ? action.config.bot_uid : "";
                                                        return (
                                                            <div
                                                                key={action.uid ?? ai}
                                                                role="group"
                                                                aria-label={t("settings.Action {{number}}", { number: position(ai) })}
                                                                className="space-y-2.5 rounded-lg border border-border bg-muted/15 p-3"
                                                            >
                                                                <div className="flex flex-wrap items-center justify-between gap-2">
                                                                    <div className="flex min-w-0 items-center gap-2">
                                                                        <span className="inline-flex size-5 shrink-0 items-center justify-center rounded-full bg-primary/10 text-[11px] font-semibold text-primary">
                                                                            {position(ai)}
                                                                        </span>
                                                                        <span className="text-sm font-medium text-foreground">
                                                                            {actionLabel(action.kind)}
                                                                        </span>
                                                                        {action.requires_previous_success && ai > 0 && (
                                                                            <span className="inline-flex items-center gap-1 rounded bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                                                                                <Link2 className="size-2.5" />
                                                                                {isKo ? "이전 성공 시" : "after prev"}
                                                                            </span>
                                                                        )}
                                                                    </div>
                                                                    <div className="flex items-center gap-1">
                                                                        <Button
                                                                            type="button"
                                                                            variant="ghost"
                                                                            size="sm"
                                                                            className="h-7 w-7 p-0"
                                                                            disabled={ai === 0}
                                                                            aria-label={label("Move action up")}
                                                                            onClick={() =>
                                                                                update(ri, {
                                                                                    actions: orderActions(move(rule.actions, ai, -1)),
                                                                                })
                                                                            }
                                                                        >
                                                                            <ArrowUp className="size-3.5" />
                                                                        </Button>
                                                                        <Button
                                                                            type="button"
                                                                            variant="ghost"
                                                                            size="sm"
                                                                            className="h-7 w-7 p-0"
                                                                            disabled={ai === rule.actions.length - 1}
                                                                            aria-label={label("Move action down")}
                                                                            onClick={() =>
                                                                                update(ri, {
                                                                                    actions: orderActions(move(rule.actions, ai, 1)),
                                                                                })
                                                                            }
                                                                        >
                                                                            <ArrowDown className="size-3.5" />
                                                                        </Button>
                                                                        <Button
                                                                            type="button"
                                                                            variant="ghost"
                                                                            size="sm"
                                                                            className="h-7 w-7 p-0 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                                                                            aria-label={label("Remove action")}
                                                                            onClick={() =>
                                                                                update(ri, {
                                                                                    actions: orderActions(
                                                                                        rule.actions.filter((_, i) => i !== ai)
                                                                                    ),
                                                                                })
                                                                            }
                                                                        >
                                                                            <Trash2 className="size-3.5" />
                                                                        </Button>
                                                                    </div>
                                                                </div>

                                                                {/* Action-specific clean controls */}
                                                                {action.kind === "stakeholders.notify" && (
                                                                    <div className="flex flex-wrap gap-3 text-xs text-foreground">
                                                                        <label className="inline-flex cursor-pointer items-center gap-2">
                                                                            <input
                                                                                type="checkbox"
                                                                                className="size-3.5 accent-primary"
                                                                                checked={action.config?.include_author ?? true}
                                                                                onChange={(event) =>
                                                                                    update(ri, {
                                                                                        actions: rule.actions.map((item, i) =>
                                                                                            i === ai
                                                                                                ? {
                                                                                                      ...action,
                                                                                                      config: {
                                                                                                          ...action.config,
                                                                                                          include_author:
                                                                                                              event.target.checked,
                                                                                                      },
                                                                                                  }
                                                                                                : item
                                                                                        ),
                                                                                    })
                                                                                }
                                                                            />
                                                                            {isKo ? "카드 작성자 포함" : "Include author"}
                                                                        </label>
                                                                        <label className="inline-flex cursor-pointer items-center gap-2">
                                                                            <input
                                                                                type="checkbox"
                                                                                className="size-3.5 accent-primary"
                                                                                checked={action.config?.include_subscribers ?? true}
                                                                                onChange={(event) =>
                                                                                    update(ri, {
                                                                                        actions: rule.actions.map((item, i) =>
                                                                                            i === ai
                                                                                                ? {
                                                                                                      ...action,
                                                                                                      config: {
                                                                                                          ...action.config,
                                                                                                          include_subscribers:
                                                                                                              event.target.checked,
                                                                                                      },
                                                                                                  }
                                                                                                : item
                                                                                        ),
                                                                                    })
                                                                                }
                                                                            />
                                                                            {isKo ? "카드 구독자 포함" : "Include subscribers"}
                                                                        </label>
                                                                    </div>
                                                                )}

                                                                {action.kind === "card.complete" && (
                                                                    <div className="flex flex-wrap gap-3 text-xs text-foreground">
                                                                        <label className="inline-flex cursor-pointer items-center gap-2">
                                                                            <input
                                                                                type="checkbox"
                                                                                className="size-3.5 accent-primary"
                                                                                checked={action.config?.move_to_closed_stage ?? true}
                                                                                onChange={(event) =>
                                                                                    update(ri, {
                                                                                        actions: rule.actions.map((item, i) =>
                                                                                            i === ai
                                                                                                ? {
                                                                                                      ...action,
                                                                                                      config: {
                                                                                                          ...action.config,
                                                                                                          move_to_closed_stage:
                                                                                                              event.target.checked,
                                                                                                      },
                                                                                                  }
                                                                                                : item
                                                                                        ),
                                                                                    })
                                                                                }
                                                                            />
                                                                            {isKo
                                                                                ? "완료(closed) 칼럼으로 이동"
                                                                                : "Move to Closed column"}
                                                                        </label>
                                                                        <label className="inline-flex cursor-pointer items-center gap-2">
                                                                            <input
                                                                                type="checkbox"
                                                                                className="size-3.5 accent-primary"
                                                                                checked={action.config?.complete_checkitems ?? true}
                                                                                onChange={(event) =>
                                                                                    update(ri, {
                                                                                        actions: rule.actions.map((item, i) =>
                                                                                            i === ai
                                                                                                ? {
                                                                                                      ...action,
                                                                                                      config: {
                                                                                                          ...action.config,
                                                                                                          complete_checkitems:
                                                                                                              event.target.checked,
                                                                                                      },
                                                                                                  }
                                                                                                : item
                                                                                        ),
                                                                                    })
                                                                                }
                                                                            />
                                                                            {isKo
                                                                                ? "미완료 체크항목도 완료 처리"
                                                                                : "Complete unchecked items"}
                                                                        </label>
                                                                    </div>
                                                                )}

                                                                {action.kind === "comments.compact" && (
                                                                    <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-foreground">
                                                                        <input
                                                                            type="checkbox"
                                                                            className="size-3.5 accent-primary"
                                                                            checked={Boolean(action.config?.best_effort)}
                                                                            onChange={(event) =>
                                                                                update(ri, {
                                                                                    ...(!event.target.checked ? { condition_match: "any" } : {}),
                                                                                    actions: orderActions(
                                                                                        rule.actions.map((item, i) =>
                                                                                            i === ai
                                                                                                ? {
                                                                                                      ...action,
                                                                                                      config: event.target.checked
                                                                                                          ? { best_effort: true }
                                                                                                          : {},
                                                                                                  }
                                                                                                : item
                                                                                        )
                                                                                    ),
                                                                                })
                                                                            }
                                                                        />
                                                                        {isKo
                                                                            ? "모델 미설정·비정상 시 압축을 건너뛰고 다음 동작 계속 실행"
                                                                            : "Skip compaction gracefully if model is unconfigured or unhealthy"}
                                                                    </label>
                                                                )}

                                                                {action.kind === "card.archive" && (
                                                                    <div className="space-y-2">
                                                                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                                                            <div className="space-y-1 text-xs font-medium text-muted-foreground">
                                                                                <span>
                                                                                    {isKo ? "추가 대기 시간" : "Archive grace period"}
                                                                                </span>
                                                                                <DurationInput
                                                                                    seconds={action.config.archive_after_seconds}
                                                                                    minSeconds={0}
                                                                                    disabled={disabled}
                                                                                    isKo={isKo}
                                                                                    ariaLabel={
                                                                                        isKo ? "아카이브 대기 시간" : "Archive delay"
                                                                                    }
                                                                                    onChange={(nextSeconds) =>
                                                                                        update(ri, {
                                                                                            actions: rule.actions.map((item, i) =>
                                                                                                i === ai
                                                                                                    ? {
                                                                                                          ...action,
                                                                                                          config: {
                                                                                                              ...action.config,
                                                                                                              archive_after_seconds:
                                                                                                                  nextSeconds,
                                                                                                          },
                                                                                                      }
                                                                                                    : item
                                                                                            ),
                                                                                        })
                                                                                    }
                                                                                />
                                                                            </div>
                                                                            <label className="space-y-1 text-xs font-medium text-muted-foreground">
                                                                                <span>{isKo ? "실행 방식" : "Executor"}</span>
                                                                                <select
                                                                                    className={selectClassName}
                                                                                    aria-label={isKo ? "실행 방식" : "Executor"}
                                                                                    value={action.executor.kind}
                                                                                    onChange={(event) => {
                                                                                        const execKind = event.target.value as
                                                                                            | "system"
                                                                                            | "compactor";
                                                                                        update(ri, {
                                                                                            actions: rule.actions.map((item, i) =>
                                                                                                i === ai
                                                                                                    ? {
                                                                                                          ...action,
                                                                                                          executor: { kind: execKind },
                                                                                                          config: {
                                                                                                              archive_after_seconds:
                                                                                                                  action.config
                                                                                                                      .archive_after_seconds,
                                                                                                              ...(execKind === "system"
                                                                                                                  ? {
                                                                                                                        require_verification: false,
                                                                                                                    }
                                                                                                                  : {}),
                                                                                                          },
                                                                                                      }
                                                                                                    : item
                                                                                            ),
                                                                                        });
                                                                                    }}
                                                                                >
                                                                                    <option value="system">
                                                                                        {isKo ? "시스템 자동 아카이브" : "System auto-archive"}
                                                                                    </option>
                                                                                    <option value="compactor">
                                                                                        {isKo
                                                                                            ? "전용 압축기 (검증 완료 필수)"
                                                                                            : "Dedicated compactor (verified only)"}
                                                                                    </option>
                                                                                </select>
                                                                            </label>
                                                                        </div>
                                                                    </div>
                                                                )}

                                                                {action.kind === "bot.invoke" && (
                                                                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                                                        <p className="text-xs text-muted-foreground sm:col-span-2">
                                                                            {label("Native bot conditions, scope, active state and frozen state remain independent eligibility checks. Interval actions also require an available card schedule.")}
                                                                        </p>
                                                                        <label className="block min-w-0 space-y-1 text-xs font-medium text-muted-foreground">
                                                                            <span>{label("Bot")}</span>
                                                                            <select
                                                                                className={selectClassName}
                                                                                aria-label={label("Bot")}
                                                                                value={botUID}
                                                                                required
                                                                                disabled={!canReadBots || botOptionsError}
                                                                                onChange={(event) => {
                                                                                    const uid = event.target.value;
                                                                                    const schedule = botOptions.schedules.find(
                                                                                        (item) =>
                                                                                            item.bot_uid === uid && item.is_available
                                                                                    );
                                                                                    update(ri, {
                                                                                        actions: rule.actions.map((item, i) =>
                                                                                            i === ai
                                                                                                ? {
                                                                                                      ...action,
                                                                                                      executor: { kind: "bot", uid },
                                                                                                      config: {
                                                                                                          bot_uid: uid,
                                                                                                          ...(rule.trigger.kind ===
                                                                                                              "interval" && schedule
                                                                                                              ? {
                                                                                                                    schedule_uid:
                                                                                                                        schedule.uid,
                                                                                                                }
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
                                                                                    <option value={botUID} disabled>{botUID}</option>
                                                                                )}
                                                                                {botOptions.bots.map((bot) => (
                                                                                    <option key={bot.uid} value={bot.uid} disabled={rule.trigger.kind === "interval" ? !bot.policy_available : !bot.entry_available}>
                                                                                        {bot.name}
                                                                                    </option>
                                                                                ))}
                                                                            </select>
                                                                        </label>
                                                                        {rule.trigger.kind === "interval" && (
                                                                            <label className="block min-w-0 space-y-1 text-xs font-medium text-muted-foreground">
                                                                                <span>{label("Schedule")}</span>
                                                                                <select
                                                                                    className={selectClassName}
                                                                                    aria-label={label("Card schedule")}
                                                                                    value={action.config.schedule_uid ?? ""}
                                                                                    disabled={!canReadBots || botOptionsError || !botUID}
                                                                                    onChange={(event) =>
                                                                                        update(ri, {
                                                                                            actions: rule.actions.map((item, i) =>
                                                                                                i === ai
                                                                                                    ? {
                                                                                                          ...action,
                                                                                                          config: {
                                                                                                              ...action.config,
                                                                                                              schedule_uid:
                                                                                                                  event.target.value,
                                                                                                          },
                                                                                                      }
                                                                                                    : item
                                                                                            ),
                                                                                        })
                                                                                    }
                                                                                >
                                                                                    <option value="" disabled>
                                                                                        {label("Select schedule")}
                                                                                    </option>
                                                                                    {botOptions.schedules
                                                                                        .filter((s) => s.bot_uid === botUID)
                                                                                        .map((schedule) => (
                                                                                            <option
                                                                                                key={schedule.uid}
                                                                                                value={schedule.uid}
                                                                                                disabled={!schedule.is_available}
                                                                                            >
                                                                                                {schedule.name}
                                                                                            </option>
                                                                                        ))}
                                                                                </select>
                                                                            </label>
                                                                        )}
                                                                    </div>
                                                                )}
                                                            </div>
                                                        );
                                                    })}
                                                </div>
                                            )}

                                            {/* Add Action Dropdown */}
                                            <div className="flex flex-wrap items-center gap-2 pt-1">
                                                <select
                                                    className={`${selectClassName} sm:max-w-xs`}
                                                    aria-label={label("Add action")}
                                                    value=""
                                                    onChange={(event) => {
                                                        const kind = event.target.value as TActionKind;
                                                        if (!kind) return;
                                                        const added = newAction(
                                                            kind,
                                                            rule.actions.some(
                                                                (a) => a.kind === "comments.compact" && !a.config?.best_effort
                                                            ),
                                                            rule.trigger.kind
                                                        );
                                                        update(ri, { actions: orderActions([...rule.actions, added]) });
                                                    }}
                                                >
                                                    <option value="">{isKo ? "+ 동작 추가..." : "+ Add action..."}</option>
                                                    {actionOptions.map((kind) => {
                                                        const intervalBlocked =
                                                            rule.trigger.kind === "interval" &&
                                                            ["author.notify", "checkitems.complete", "timers.stop"].includes(kind);
                                                        return (
                                                            <option key={kind} value={kind} disabled={intervalBlocked}>
                                                                {actionLabel(kind)}
                                                            </option>
                                                        );
                                                    })}
                                                </select>
                                            </div>
                                        </div>

                                        {/* Collapsible Advanced Settings */}
                                        <div className="px-4 py-2.5">
                                            <button
                                                type="button"
                                                onClick={() => toggleAdvanced(ri)}
                                                className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground hover:text-foreground"
                                            >
                                                <SlidersHorizontal className="size-3.5" aria-hidden="true" />
                                                {isKo ? "고급 설정 (확인 주기 · 조건 결합)" : "Advanced (check interval, match mode)"}
                                                {isAdvanced ? (
                                                    <ChevronDown className="size-3.5" />
                                                ) : (
                                                    <ChevronRight className="size-3.5" />
                                                )}
                                            </button>
                                            {isAdvanced && (
                                                <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
                                                    {rule.trigger.kind === "interval" && (
                                                        <div className="space-y-1 text-xs font-medium text-muted-foreground">
                                                            <span>{isKo ? "검사 주기 (최대 1일)" : label("Rule interval minutes")}</span>
                                                            <DurationInput
                                                                seconds={rule.trigger.interval_seconds}
                                                                minSeconds={60}
                                                                maxSeconds={86400}
                                                                disabled={disabled}
                                                                isKo={isKo}
                                                                ariaLabel={isKo ? "검사 주기" : "Check interval"}
                                                                onChange={(nextSeconds) =>
                                                                    update(ri, {
                                                                        trigger: { kind: "interval", interval_seconds: nextSeconds },
                                                                    })
                                                                }
                                                            />
                                                        </div>
                                                    )}
                                                    <label className="space-y-1 text-xs font-medium text-muted-foreground">
                                                        <span>{isKo ? "조건 결합 방식" : label("Condition match")}</span>
                                                        <select
                                                            className={selectClassName}
                                                            aria-label={label("Condition match")}
                                                            value={strictCompact ? "any" : rule.condition_match}
                                                            disabled={strictCompact}
                                                            onChange={(event) =>
                                                                update(ri, {
                                                                    condition_match: event.target.value as "all" | "any",
                                                                })
                                                            }
                                                        >
                                                            <option value="all">
                                                                {isKo ? "모든 조건 만족 (AND)" : label("All conditions")}
                                                            </option>
                                                            <option value="any">
                                                                {label("Any condition")}
                                                            </option>
                                                        </select>
                                                    </label>
                                                    {strictCompact && (
                                                        <p className={`${calloutClassName} sm:col-span-2`}>
                                                            {label(
                                                                "Compaction thresholds use OR. Remove a threshold to disable it; " +
                                                                    "at least one positive threshold is required. Unrelated conditions belong in a separate rule."
                                                            )}
                                                        </p>
                                                    )}
                                                </div>
                                            )}
                                        </div>
                                    </div>
                                )}
                            </div>
                        );
                    })}
                </div>
            )}

            {/* Preset Picker Panel */}
            {presetPickerOpen && sortedPresets.length > 0 && (
                <div className="space-y-2 rounded-xl border border-primary/30 bg-primary/5 p-3">
                    <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-foreground">
                            <Sparkles className="size-3.5 text-primary" aria-hidden="true" />
                            {isKo ? "추천 자동화 규칙 선택" : "Choose a recommended rule preset"}
                        </span>
                        <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="h-6 px-2 text-xs"
                            onClick={() => setPresetPickerOpen(false)}
                        >
                            {isKo ? "닫기" : "Close"}
                        </Button>
                    </div>
                    <div className="grid grid-cols-1 gap-2">
                        {sortedPresets.map((preset) => {
                            const recommended = Boolean(stageKey && preset.recommended_stages.includes(stageKey));
                            return (
                                <button
                                    key={preset.id}
                                    type="button"
                                    onClick={() => addPreset(preset)}
                                    className="flex flex-col items-start gap-0.5 rounded-lg border border-border/80 bg-background px-3 py-2.5 text-left transition-colors hover:border-primary/50 hover:bg-muted/40"
                                >
                                    <div className="flex w-full items-center justify-between gap-2">
                                        <span className="text-xs font-semibold text-foreground">
                                            {preset.name[langKey] || preset.name.en}
                                        </span>
                                        {recommended && (
                                            <span className="shrink-0 rounded-full bg-primary/15 px-2 py-0.5 text-[10px] font-semibold text-primary">
                                                {isKo ? "이 단계 추천" : "Recommended"}
                                            </span>
                                        )}
                                    </div>
                                    <span className="text-[11px] leading-relaxed text-muted-foreground">
                                        {preset.description[langKey] || preset.description.en}
                                    </span>
                                </button>
                            );
                        })}
                    </div>
                </div>
            )}

            {/* Bottom Add Buttons */}
            <div className="flex flex-wrap items-center gap-2">
                {sortedPresets.length > 0 && (
                    <Button
                        type="button"
                        variant="default"
                        size="sm"
                        className="h-9 gap-1.5"
                        onClick={() => setPresetPickerOpen((open) => !open)}
                    >
                        <Sparkles className="size-3.5" aria-hidden="true" />
                        {isKo ? "추천 규칙 추가" : "Add preset rule"}
                    </Button>
                )}
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="h-9 gap-1.5 border-dashed"
                    onClick={() => {
                        const nextIndex = rules.length;
                        onChange([...rules, newRule()]);
                        setExpandedIndices((prev) => ({ ...prev, [nextIndex]: true }));
                    }}
                >
                    <Plus className="size-3.5" aria-hidden="true" />
                    {label("Add rule")}
                </Button>
            </div>
        </fieldset>
    );
}
