import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { Routing } from "@langboard/core/constants";
import { Utils } from "@langboard/core/utils";
import Button from "@/components/base/Button";
import IconComponent from "@/components/base/IconComponent";
import Toast from "@/components/base/Toast";
import { api } from "@/core/helpers/Api";
import type { IWorkflowStage } from "@/controllers/api/settings/workflowStages/useWorkflowStages";
import { metadataDisplay } from "@/core/utils/MetadataDisplay";

interface WorkflowSnapshot {
    workflow_stages: Record<string, IWorkflowStage>;
    available_columns: { uid: string; name: string; workflow_stage: string | null }[];
    choices: { stage: string; required: boolean; stage_active: boolean; status: string; column_uid: string | null; candidates: string[] }[];
}

interface WorkflowGateProps {
    projectUID: string;
    appKey: string;
    hasRequirements: boolean;
}

export default function AppPanelWorkflowGate({ projectUID, appKey, hasRequirements }: WorkflowGateProps) {
    if (!hasRequirements) return null;
    return <WorkflowMapping key={JSON.stringify([projectUID, appKey])} projectUID={projectUID} appKey={appKey} />;
}

function WorkflowMapping({ projectUID, appKey }: Pick<WorkflowGateProps, "projectUID" | "appKey">) {
    const [t, i18n] = useTranslation();
    const [snapshot, setSnapshot] = useState<WorkflowSnapshot | null>(null);
    const [busyStage, setBusyStage] = useState<string | null>(null);
    const [expanded, setExpanded] = useState(false);

    const load = useCallback(async () => {
        try {
            const { data } = await api.get<WorkflowSnapshot>(`/board/${projectUID}/settings/apps/${encodeURIComponent(appKey)}/workflow`, {
                env: { interceptToast: true } as never,
            });
            setSnapshot(data);
        } catch {
            setSnapshot(null);
        }
    }, [appKey, projectUID]);

    useEffect(() => {
        void load();
    }, [load]);

    if (!snapshot) return null;

    const unresolved = snapshot.choices.filter((c) => c.required && c.status !== "resolved");
    if (unresolved.length === 0) return null;

    const stageLabel = (key: string) => {
        const stage = snapshot.workflow_stages?.[key];
        return stage ? metadataDisplay(stage, stage.translations, i18n.resolvedLanguage ?? i18n.language).name : key;
    };

    const createColumnForStage = async (stageKey: string) => {
        setBusyStage(stageKey);
        try {
            const name = stageLabel(stageKey);
            await api.post(Utils.String.format(Routing.API.BOARD.COLUMN.CREATE, { uid: projectUID }), {
                name,
                workflow_stage: stageKey,
            });
            Toast.Add.success(t("project.settings.Created stage column", { name }));
            await load();
        } catch {
            Toast.Add.error(t("project.settings.Stage column creation failed"));
        } finally {
            setBusyStage(null);
        }
    };

    const mapExistingColumn = async (stageKey: string, columnUID: string) => {
        if (!columnUID) return;
        setBusyStage(stageKey);
        try {
            const current = snapshot.available_columns.find((col) => col.uid === columnUID);
            if (!current) return;
            await api.put(Utils.String.format(Routing.API.BOARD.COLUMN.CHANGE_WORKFLOW_STAGE, { uid: projectUID, project_column_uid: columnUID }), {
                workflow_stage: stageKey,
                expected_workflow_stage: current.workflow_stage ?? null,
            });
            Toast.Add.success(t("project.settings.Stage column linked", { name: current.name, stage: stageLabel(stageKey) }));
            await load();
        } catch {
            Toast.Add.error(t("project.settings.Stage column mapping failed"));
        } finally {
            setBusyStage(null);
        }
    };

    return (
        <div className="border-b border-amber-500/30 bg-amber-500/10 px-3 py-2.5 text-xs" data-app-workflow-gate="true">
            <div className="flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5 font-medium text-amber-300">
                    <IconComponent icon="alert-triangle" className="size-3.5 shrink-0" aria-hidden="true" />
                    <span className="truncate">{t("project.settings.Missing stage count", { total: unresolved.length })}</span>
                </div>
                <Button size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => setExpanded((v) => !v)}>
                    {expanded ? t("common.Collapse") : t("project.settings.Map columns")}
                </Button>
            </div>
            {expanded && (
                <div className="mt-2 space-y-2">
                    {unresolved.map((choice) => {
                        const isBusy = busyStage !== null || !choice.stage_active;
                        return (
                            <div key={choice.stage} className="flex flex-col gap-1.5 rounded-lg border border-border/60 bg-background/80 p-2">
                                <div className="flex items-center justify-between gap-2">
                                    <span className="font-semibold text-foreground">{stageLabel(choice.stage)}</span>
                                    <code className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">{choice.stage}</code>
                                </div>
                                <div className="flex items-center gap-1.5">
                                    <select
                                        aria-label={t("project.settings.Choose stage column", { stage: stageLabel(choice.stage) })}
                                        className="h-7 min-w-0 flex-1 rounded border border-input bg-background px-2 text-xs"
                                        value=""
                                        disabled={isBusy}
                                        onChange={(e) => {
                                            if (e.target.value) void mapExistingColumn(choice.stage, e.target.value);
                                        }}
                                    >
                                        <option value="">{t("project.settings.Choose existing column")}</option>
                                        {snapshot.available_columns.map((col) => (
                                            <option key={col.uid} value={col.uid}>
                                                {col.name}
                                                {col.workflow_stage ? ` (${stageLabel(col.workflow_stage)})` : ""}
                                            </option>
                                        ))}
                                    </select>
                                    <Button
                                        size="sm"
                                        variant="secondary"
                                        className="h-7 shrink-0 px-2 text-xs"
                                        disabled={isBusy}
                                        onClick={() => void createColumnForStage(choice.stage)}
                                    >
                                        + {t("project.settings.Create automatically")}
                                    </Button>
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}
        </div>
    );
}
