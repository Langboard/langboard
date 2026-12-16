import AgentSlotGlyph from "@/components/AgentSlotGlyph";
import type { IWorkState } from "@/core/models/ProjectCard";
import { useEffect, useReducer } from "react";
import { useTranslation } from "react-i18next";

const reasonKeys: Record<string, string> = {
    dependency_unavailable: "Prerequisite unavailable",
    dependency_archived: "Prerequisite archived",
    dependency_unfinished: "Prerequisite unfinished",
    approval_pending: "Decision required",
    verification_stale: "Verification is stale",
    workflow_policy_unavailable: "Workflow policy unavailable",
    workflow_unclassified: "Workflow not assigned",
    verification_evidence_unavailable: "Verification evidence missing",
    closed_with_open_checkitems: "Unfinished checklist",
    active_with_all_checkitems_completed: "Checklist complete; workflow still active",
    archived_with_running_timer: "Timer still running",
};

const reasonPriority = Object.keys(reasonKeys);
const neutralReasons = new Set([
    "dependencies_clear",
    "verification_recorded",
    "agent_lifecycle_unavailable",
    "blocker_policy_unavailable",
    "archived",
]);

export type WorkStateSummary = Pick<
    IWorkState,
    "workflow_stage" | "completed" | "lifecycle" | "material_kind" | "blocker_state" | "execution_state" | "verification_state" | "active_lease"
> & {
    reasons: Array<Pick<IWorkState["reasons"][number], "code">>;
    state_inconsistency: Array<Pick<IWorkState["state_inconsistency"][number], "code">>;
};

export function CardLeaseBadge({ lease }: { lease: IWorkState["active_lease"] }) {
    const [tick, refresh] = useReducer((value: number) => value + 1, 0);
    const expiry = Date.parse(lease?.expires_at ?? "");
    useEffect(() => {
        const remaining = expiry - Date.now();
        if (!Number.isFinite(remaining) || remaining <= 0) return;
        const timer = window.setTimeout(refresh, remaining % 60_000 || 60_000);
        return () => window.clearTimeout(timer);
    }, [expiry, tick]);
    const remaining = expiry - Date.now();
    if (!lease || !Number.isFinite(remaining) || remaining <= 0) return null;

    const duration = `${Math.ceil(remaining / 60_000)}m`;
    const label = `${lease.holder_name} · #${lease.slot_index} (${duration})`;
    return (
        <span
            data-agent-lease-badge=""
            className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-md bg-primary/10 px-1.5 py-0.5 text-xs font-medium text-primary"
            title={label}
            aria-label={label}
        >
            <AgentSlotGlyph glyphId={lease.glyph_id} />
            <bdi className="max-w-36 truncate">{lease.holder_name}</bdi>
            <span className="shrink-0 tabular-nums">{duration}</span>
        </span>
    );
}

function statusKey(state: WorkStateSummary): string {
    if (state.lifecycle === "archived") return "archived";
    if (state.completed === true) return "completed";
    if (state.blocker_state === "blocked") return "blocked";
    if (state.blocker_state === "needs_approval") return "approval";
    if (state.blocker_state === "needs_input") return "input";
    if (state.execution_state === "failed") return "failed";
    if (state.execution_state === "paused") return "paused";
    if (state.execution_state === "queued") return "queued";
    if (state.material_kind !== "work") return "reference";
    if (["human_active", "agent_active", "external_active"].includes(state.execution_state ?? "") || state.workflow_stage === "active")
        return "active";
    if (state.workflow_stage === "review") return "review";
    return "pending";
}

/** Present the current server projection; never infer approval from progress. */
export default function BoardCardWorkState({ state }: { state: WorkStateSummary | undefined }) {
    const [t] = useTranslation();
    if (!state) return null;

    const reason = state.state_inconsistency?.[0]?.code ?? reasonPriority.find((code) => state.reasons?.some((item) => item.code === code));
    // Never render raw messages/source refs: inaccessible prerequisites stay opaque.
    const reasonKey = reason
        ? (reasonKeys[reason] ?? "Status details unavailable")
        : state.reasons?.some((item) => !neutralReasons.has(item.code))
          ? "Status details unavailable"
          : undefined;
    const summary = [t(`card.Work state ${statusKey(state)}`), reasonKey && t(`card.${reasonKey}`)].filter(Boolean).join(" · ");

    return (
        <span
            data-board-card-work-state=""
            className="mt-1 flex items-center gap-1.5 truncate text-xs font-normal text-muted-foreground"
            title={summary}
        >
            {state.active_lease && <CardLeaseBadge lease={state.active_lease} />}
            <span className="sr-only">{t("card.Work state")}: </span>
            <span className="truncate">{summary}</span>
        </span>
    );
}
