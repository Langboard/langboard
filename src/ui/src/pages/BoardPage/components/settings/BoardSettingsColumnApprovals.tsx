import Button from "@/components/base/Button";
import { api } from "@/core/helpers/Api";
import { useBoardSettings } from "@/core/providers/BoardSettingsProvider";
import { useQuery } from "@tanstack/react-query";
import { isAxiosError } from "axios";
import { useState } from "react";
import { useTranslation } from "react-i18next";

type Option = { uid: string; label: string };
type Destination = { kind: "previous" | "leftmost" | "column" | "workflow"; column_uid?: string; stage?: string };
type Group = { kind: "team" | "group"; uid: string; required: number };
type Policy = { people: string[]; bots: string[]; groups: Group[]; approved: Destination; rejected: Destination };
type Column = Option & { stage: string | null; policy: Policy | null; revision: string };
type Settings = { columns: Column[]; people: Option[]; bots: Option[]; teams: Option[]; groups: Option[] };
const emptyPolicy = (): Policy => ({ people: [], bots: [], groups: [], approved: { kind: "previous" }, rejected: { kind: "previous" } });
const selectClass = "min-w-0 rounded border bg-background px-2 py-1.5";

export default function BoardSettingsColumnApprovals() {
    const { project, currentUser, canEditBasicInfo } = useBoardSettings();
    const { t } = useTranslation();
    const [selected, setSelected] = useState("");
    const query = useQuery({
        queryKey: ["column-approvals", project.uid, currentUser.uid],
        enabled: canEditBasicInfo,
        queryFn: async ({ signal }) => (await api.get<Settings>(`/board/${project.uid}/column-approvals`, { signal })).data,
    });
    if (!canEditBasicInfo) return null;
    if (query.isError) return <p role="alert">{t("card.decision.Request failed")}</p>;
    if (!query.data) return <p role="status">{t("common.Loading...")}</p>;
    const column = query.data.columns.find((item) => item.uid === selected) ?? query.data.columns[0];
    if (!column) return null;
    return (
        <div className="space-y-4">
            <label className="grid gap-1">
                <span>{t("board.columnApproval.Target column")}</span>
                <select className={selectClass} value={column.uid} onChange={(event) => setSelected(event.target.value)}>
                    {query.data.columns.map((item) => (
                        <option value={item.uid} key={item.uid}>
                            {item.label}
                        </option>
                    ))}
                </select>
            </label>
            <PolicyEditor
                key={`${column.uid}:${column.revision}`}
                projectUID={project.uid}
                column={column}
                settings={query.data}
                saved={() => void query.refetch()}
            />
        </div>
    );
}

function PolicyEditor({ projectUID, column, settings, saved }: { projectUID: string; column: Column; settings: Settings; saved: () => void }) {
    const { t } = useTranslation();
    const [enabled, setEnabled] = useState(!!column.policy);
    const [draft, setDraft] = useState(column.policy ?? emptyPolicy());
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const groupOptions = [
        ...settings.teams.map((item) => ({ ...item, kind: "team" as const })),
        ...settings.groups.map((item) => ({ ...item, kind: "group" as const })),
    ];
    const locales = (key: string) => t(`board.columnApproval.${key}`);
    const save = async () => {
        setBusy(true);
        setError("");
        try {
            await api.put(`/board/${projectUID}/column/${column.uid}/approval`, {
                policy: enabled ? draft : null,
                expected_revision: column.revision,
            });
            saved();
        } catch (error) {
            setError((isAxiosError<{ message?: string }>(error) && error.response?.data?.message) || t("card.decision.Request failed"));
        } finally {
            setBusy(false);
        }
    };
    return (
        <form
            className="space-y-3"
            onSubmit={(event) => {
                event.preventDefault();
                void save();
            }}
        >
            <fieldset disabled={busy} className="space-y-4">
                <label className="flex items-center gap-2">
                    <input type="checkbox" checked={enabled} onChange={(event) => setEnabled(event.target.checked)} />
                    {locales("Require approval")}
                </label>
                {enabled && (
                    <>
                        <PeoplePicker
                            title={locales("Required approvers")}
                            choices={settings.people}
                            values={draft.people}
                            onChange={(people) => setDraft({ ...draft, people })}
                        />
                        <fieldset className="space-y-2 rounded border p-3">
                            <legend>{locales("Group quorum")}</legend>
                            {draft.groups.map((group) => (
                                <div className="flex flex-wrap items-center gap-2" key={`${group.kind}:${group.uid}`}>
                                    <span>{groupOptions.find((item) => item.kind === group.kind && item.uid === group.uid)?.label ?? group.uid}</span>
                                    <input
                                        type="number"
                                        min={1}
                                        max={256}
                                        required
                                        className="w-20 rounded border bg-background p-1"
                                        aria-label={locales("Required votes")}
                                        value={group.required}
                                        onChange={(event) =>
                                            setDraft({
                                                ...draft,
                                                groups: draft.groups.map((item) =>
                                                    item === group ? { ...item, required: event.target.valueAsNumber } : item
                                                ),
                                            })
                                        }
                                    />
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="sm"
                                        onClick={() => setDraft({ ...draft, groups: draft.groups.filter((item) => item !== group) })}
                                    >
                                        {locales("Remove")}
                                    </Button>
                                </div>
                            ))}
                            <select
                                className={selectClass}
                                value=""
                                aria-label={locales("Add group")}
                                onChange={(event) => {
                                    const group = groupOptions.find((item) => `${item.kind}:${item.uid}` === event.target.value);
                                    if (group) setDraft({ ...draft, groups: [...draft.groups, { uid: group.uid, kind: group.kind, required: 1 }] });
                                }}
                            >
                                <option value="">{locales("Add group")}</option>
                                {groupOptions
                                    .filter((choice) => !draft.groups.some((item) => item.kind === choice.kind && item.uid === choice.uid))
                                    .map((item) => (
                                        <option value={`${item.kind}:${item.uid}`} key={`${item.kind}:${item.uid}`}>
                                            {locales(item.kind === "team" ? "Board group" : "Langboard group")} · {item.label}
                                        </option>
                                    ))}
                            </select>
                        </fieldset>
                        <PeoplePicker
                            title={locales("Required bots")}
                            choices={settings.bots}
                            values={draft.bots}
                            onChange={(bots) => setDraft({ ...draft, bots })}
                        />
                        <DestinationPicker
                            label={locales("On approval")}
                            value={draft.approved}
                            columns={settings.columns}
                            onChange={(approved) => setDraft({ ...draft, approved })}
                        />
                        <DestinationPicker
                            label={locales("On rejection")}
                            value={draft.rejected}
                            columns={settings.columns}
                            onChange={(rejected) => setDraft({ ...draft, rejected })}
                        />
                    </>
                )}
            </fieldset>
            {error && (
                <p className="text-sm text-destructive" role="alert">
                    {error}
                </p>
            )}
            <Button type="submit" disabled={busy}>
                {t("common.Save")}
            </Button>
        </form>
    );
}

function PeoplePicker({
    title,
    choices,
    values,
    onChange,
}: {
    title: string;
    choices: Option[];
    values: string[];
    onChange: (values: string[]) => void;
}) {
    const { t } = useTranslation();
    return (
        <fieldset className="space-y-2 rounded border p-3">
            <legend>{title}</legend>
            <div className="flex flex-wrap gap-1">
                {values.map((uid) => (
                    <Button key={uid} type="button" size="sm" variant="secondary" onClick={() => onChange(values.filter((value) => value !== uid))}>
                        {choices.find((item) => item.uid === uid)?.label ?? uid} ×
                    </Button>
                ))}
            </div>
            <select
                className={selectClass}
                value=""
                aria-label={title}
                onChange={(event) => {
                    if (event.target.value) onChange([...values, event.target.value]);
                }}
            >
                <option value="">{t("board.columnApproval.Add")}</option>
                {choices
                    .filter((item) => !values.includes(item.uid))
                    .map((item) => (
                        <option value={item.uid} key={item.uid}>
                            {item.label}
                        </option>
                    ))}
            </select>
        </fieldset>
    );
}

function DestinationPicker({
    label,
    value,
    columns,
    onChange,
}: {
    label: string;
    value: Destination;
    columns: Column[];
    onChange: (value: Destination) => void;
}) {
    const { t } = useTranslation();
    const choices = value.kind === "workflow" ? columns.filter((column) => column.stage === value.stage) : columns;
    return (
        <fieldset className="flex flex-wrap gap-2">
            <legend>{label}</legend>
            <select
                className={selectClass}
                value={value.kind}
                aria-label={label}
                onChange={(event) => onChange({ kind: event.target.value as Destination["kind"] })}
            >
                {(["previous", "leftmost", "column", "workflow"] as const).map((kind) => (
                    <option key={kind} value={kind}>
                        {t(`board.columnApproval.${kind}`)}
                    </option>
                ))}
            </select>
            {value.kind === "workflow" && (
                <select
                    required
                    className={selectClass}
                    value={value.stage ?? ""}
                    aria-label={t("board.columnApproval.workflow")}
                    onChange={(event) => onChange({ kind: value.kind, stage: event.target.value || undefined })}
                >
                    <option value="">{t("board.columnApproval.workflow")}</option>
                    {[...new Set(columns.map((column) => column.stage).filter((stage): stage is string => !!stage))].map((stage) => (
                        <option value={stage} key={stage}>
                            {stage}
                        </option>
                    ))}
                </select>
            )}
            {(value.kind === "column" || (value.kind === "workflow" && value.stage)) && (
                <select
                    required
                    className={selectClass}
                    value={value.column_uid ?? ""}
                    aria-label={t("board.columnApproval.column")}
                    onChange={(event) => onChange({ ...value, column_uid: event.target.value || undefined })}
                >
                    <option value="">{t("board.columnApproval.column")}</option>
                    {choices.map((column) => (
                        <option value={column.uid} key={column.uid}>
                            {column.label}
                        </option>
                    ))}
                </select>
            )}
        </fieldset>
    );
}
