import AgentSlotGlyph from "@/components/AgentSlotGlyph";
import type { IWorkState } from "@/core/models/ProjectCard";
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

function formatLeaseMinutes(expiresAt: string): string | null {
    const ms = Date.parse(expiresAt) - Date.now();
    if (!Number.isFinite(ms) || ms <= 0) return null;
    const mins = Math.max(1, Math.ceil(ms / 60_000));
    return `${mins}m`;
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

    const lease = state.active_lease;
    const leaseRemaining = lease ? formatLeaseMinutes(lease.expires_at) : null;
    const leaseTooltip = lease
        ? `${lease.holder_name} · #${lease.slot_index}${leaseRemaining ? ` (${leaseRemaining})` : ""}`
        : undefined;

    return (
        <span
            data-board-card-work-state=""
            className="mt-1 flex items-center gap-1.5 truncate text-xs font-normal text-muted-foreground"
            title={leaseTooltip ? `${summary} · ${leaseTooltip}` : summary}
        >
            {lease && leaseRemaining && (
                <span
                    data-agent-lease-badge=""
                    className="inline-flex shrink-0 items-center gap-1 rounded bg-muted/70 px-1 py-0.5 text-[11px] leading-none text-muted-foreground"
                    title={leaseTooltip}
                >
                    <AgentSlotGlyph glyphId={lease.glyph_id} />
                    <span className="tabular-nums">{leaseRemaining}</span>
                </span>
            )}
            <span className="sr-only">{t("card.Work state")}: </span>
            <span className="truncate">{summary}</span>
        </span>
    );
}
