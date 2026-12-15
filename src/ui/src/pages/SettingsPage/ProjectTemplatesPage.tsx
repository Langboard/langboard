import { useGetGlobalLabels } from "@/controllers/api/settings/globalLabels/useGlobalLabels";
import { globalLabelDisplay } from "@/core/utils/LabelDisplay";
import Input from "@/components/base/Input";
import Textarea from "@/components/base/Textarea";
import { useWorkflowStages } from "@/controllers/api/settings/workflowStages/useWorkflowStages";
import { metadataDisplay } from "@/core/utils/MetadataDisplay";
import Button from "@/components/base/Button";
import IconComponent from "@/components/base/IconComponent";
import Toast from "@/components/base/Toast";
import { cn } from "@/core/utils/ComponentUtils";
import {
    IProjectTemplate,
    useGetTemplateBots,
    ITemplateColumn,
    useSaveProjectTemplate,
    useGetProjectTemplates,
    useSetDefaultProjectTemplate,
} from "@/controllers/api/settings/projectTemplates/useProjectTemplates";
import { usePageHeader } from "@/core/providers/PageHeaderProvider";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

async function loadChoices(pending: { current: boolean }, load: (input: object) => Promise<unknown>) {
    if (pending.current) return;
    pending.current = true;
    try {
        await load({});
    } catch {
        // Each mutation exposes its own retry action without resetting the draft.
    } finally {
        pending.current = false;
    }
}

function ProjectTemplatesPage() {
    const savingRef = useRef(false);
    const draftSessionRef = useRef(0);
    const defaultSavingRef = useRef(false);
    const botsRequestRef = useRef(false);
    const labelsRequestRef = useRef(false);
    const [t, i18n] = useTranslation();
    const { setPageAliasRef } = usePageHeader();
    const [templates, setTemplates] = useState<IProjectTemplate[]>([]);
    const [selected, setSelected] = useState<string>();
    const { mutateAsync: getTemplates } = useGetProjectTemplates({ interceptToast: true });
    const { mutateAsync: setDefault, isPending } = useSetDefaultProjectTemplate({ interceptToast: true });
    const { mutateAsync: saveTemplate, isPending: isSaving } = useSaveProjectTemplate();
    const { load } = useWorkflowStages();
    const stages = load.data ?? [];
    const [draft, setDraft] = useState<{
        uid?: string;
        name: string;
        description: string;
        global_label_uids: string[];
        internal_bot_uids?: string[];
        columns: ITemplateColumn[];
    } | null>(null);
    const draftRef = useRef(draft);
    useLayoutEffect(() => {
        draftRef.current = draft;
    }, [draft]);
    const [botsChanged, setBotsChanged] = useState(false);
    const { mutateAsync: getBots, data: bots = [], isError: botsFailed, isSuccess: botsLoaded } = useGetTemplateBots();
    const { mutateAsync: getLabels, data: labels = [], isError: labelsFailed, isSuccess: labelsLoaded } = useGetGlobalLabels();
    const [language, setLanguage] = useState("en");
    const [newLanguage, setNewLanguage] = useState("");
    const [error, setError] = useState(false);
    const [templatesLoading, setTemplatesLoading] = useState(true);
    const [templatesFailed, setTemplatesFailed] = useState(false);
    const selectedTemplate = templates.find((template) => template.name === selected);
    const editedTemplate = templates.find((template) => template.uid === draft?.uid);

    const loadTemplates = async () => {
        setTemplatesLoading(true);
        setTemplatesFailed(false);
        try {
            const items = await getTemplates({});
            setTemplates(items);
            setSelected((previous) =>
                items.some((item) => item.name === previous) ? previous : (items.find((item) => item.is_default)?.name ?? items[0]?.name)
            );
        } catch {
            setTemplatesFailed(true);
        } finally {
            setTemplatesLoading(false);
        }
    };

    const loadBots = () => loadChoices(botsRequestRef, getBots);
    const loadLabels = () => loadChoices(labelsRequestRef, getLabels);

    useEffect(() => {
        setPageAliasRef.current(t("settings.Project templates"));
    }, [setPageAliasRef, t]);

    useEffect(() => {
        void loadBots();
        void loadLabels();
        void loadTemplates();
    }, []);

    const edit = (template?: IProjectTemplate) => {
        draftSessionRef.current++;
        setBotsChanged(false);
        setError(false);
        setLanguage("en");
        setNewLanguage("");
        setDraft(
            template
                ? {
                      uid: template.uid,
                      name: template.name,
                      description: template.description ?? "",
                      global_label_uids: [...(template.global_label_uids ?? [])],
                      internal_bot_uids: template.internal_bot_selections?.map((bot) => bot.internal_bot_uid).filter((uid): uid is string => !!uid),
                      columns: (
                          template.column_definitions ??
                          template.columns.map((name, index) => ({
                              name,
                              description: template.column_descriptions?.[index] ?? "",
                              workflow_stage: null,
                              translations: {},
                          }))
                      ).map((column) => ({ ...column, translations: { ...column.translations } })),
                  }
                : { name: "", description: "", global_label_uids: [], columns: [{ name: "", description: "", workflow_stage: null }] }
        );
    };
    const updateColumn = (index: number, fields: Partial<ITemplateColumn>) =>
        setDraft(
            (current) => current && { ...current, columns: current.columns.map((column, i) => (i === index ? { ...column, ...fields } : column)) }
        );
    const persist = async () => {
        if (!draft || savingRef.current) return;
        savingRef.current = true;
        const session = draftSessionRef.current;
        try {
            const result = await saveTemplate({ ...draft, internal_bot_uids: botsChanged ? draft.internal_bot_uids : undefined });
            setTemplates((items) => [...items.filter((item) => item.uid !== result.uid), result]);
            const savedName = templates.find((item) => item.uid === draft.uid)?.name;
            setSelected((previous) => (draftSessionRef.current === session || (savedName && previous === savedName) ? result.name : previous));
            const current = draftRef.current;
            if (draftSessionRef.current === session && current) {
                // A changed draft still belongs to this save, but its newer fields must survive.
                setDraft(current === draft ? null : { ...current, uid: result.uid });
                setError(false);
            }
        } catch {
            if (draftSessionRef.current === session) setError(true);
        } finally {
            savingRef.current = false;
        }
    };
    const languages = new Set(["en", ...(draft?.columns.flatMap((column) => Object.keys(column.translations ?? {})) ?? [])]);
    const stageByKey = new Map(stages.map((stage) => [stage.key, stage]));
    const activeStages = stages.filter((stage) => stage.is_active);

    return (
        <section className="mx-auto w-full max-w-5xl space-y-6 p-4 md:p-6">
            <header className="flex flex-wrap items-start justify-between gap-4 border-b border-border/60 pb-4">
                <div className="space-y-1">
                    <h1 className="text-xl font-semibold tracking-tight text-foreground">{t("settings.Project templates")}</h1>
                    <p className="text-sm text-muted-foreground">{t("settings.New projects use this template when no template is specified.")}</p>
                </div>
                <Button disabled={templatesLoading || templatesFailed} onClick={() => edit()}>
                    <IconComponent icon="plus" size="4" className="mr-1.5" />
                    {t("settings.New template")}
                </Button>
            </header>

            {templatesLoading && (
                <div role="status" className="grid gap-3 sm:grid-cols-2">
                    {[0, 1].map((idx) => (
                        <div key={idx} className="h-32 animate-pulse rounded-2xl border border-border/60 bg-card/50 p-4" />
                    ))}
                </div>
            )}

            {templatesFailed && (
                <div
                    role="alert"
                    className="flex items-center justify-between gap-3 rounded-xl border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive"
                >
                    <span>{t("errors.Internal server error")}</span>
                    <Button variant="outline" size="sm" onClick={() => void loadTemplates()}>
                        {t("common.Retry")}
                    </Button>
                </div>
            )}

            {!templatesLoading && !templatesFailed && templates.length > 0 && (
                <div className="grid gap-3 sm:grid-cols-2">
                    {templates.map((template) => {
                        const isSelected = template.name === selected;
                        return (
                            <div
                                key={template.uid}
                                role="group"
                                aria-label={template.name}
                                className={cn(
                                    "relative flex min-w-0 flex-col justify-between gap-3 rounded-2xl border p-4 text-left transition-all",
                                    isSelected
                                        ? "border-primary bg-primary/5 shadow-sm ring-1 ring-primary/30"
                                        : "border-border/70 bg-card/70 hover:border-primary/40 hover:bg-card"
                                )}
                            >
                                <button
                                    type="button"
                                    aria-label={template.name}
                                    aria-pressed={isSelected}
                                    onClick={() => setSelected(template.name)}
                                    className="absolute inset-0 rounded-2xl focus-visible:ring-2 focus-visible:ring-primary"
                                />
                                <div className="space-y-2">
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                        <span className="truncate text-base font-semibold text-foreground">{template.name}</span>
                                        <div className="flex items-center gap-1.5">
                                            {template.is_default && (
                                                <span className="inline-flex items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2 py-0.5 text-[11px] font-medium text-emerald-400">
                                                    <IconComponent icon="check" size="3" />
                                                    {t("settings.interfaceText.Default")}
                                                </span>
                                            )}
                                            {template.is_builtin && (
                                                <span className="inline-flex items-center gap-1 rounded-full border border-border/70 bg-muted/60 px-2 py-0.5 text-[11px] text-muted-foreground">
                                                    {t("settings.interfaceText.Builtin")}
                                                </span>
                                            )}
                                        </div>
                                    </div>
                                    {template.description && <p className="line-clamp-2 text-xs text-muted-foreground">{template.description}</p>}
                                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                                        {template.columns.map((colName, idx) => {
                                            const def = template.column_definitions?.[idx];
                                            const st = def?.workflow_stage ? stageByKey.get(def.workflow_stage) : undefined;
                                            const colDisplay = metadataDisplay(
                                                { name: colName, description: "" },
                                                def?.translations,
                                                i18n.language
                                            ).name;
                                            return (
                                                <span
                                                    key={`${idx}-${colName}`}
                                                    className="inline-flex items-center gap-1.5 rounded-lg border border-border/70 bg-background/80 px-2 py-1 text-xs font-medium text-foreground/90"
                                                >
                                                    <span
                                                        className="size-2 shrink-0 rounded-full"
                                                        style={{ backgroundColor: st?.color || "#64748B" }}
                                                    />
                                                    <span>{colDisplay}</span>
                                                </span>
                                            );
                                        })}
                                    </div>
                                </div>
                                <div className="relative flex flex-wrap items-center justify-end gap-2 border-t border-border/50 pt-2.5">
                                    {!template.is_default && (
                                        <Button
                                            type="button"
                                            size="sm"
                                            variant={isSelected ? "default" : "outline"}
                                            disabled={isPending}
                                            onClick={() => {
                                                setSelected(template.name);
                                                if (!defaultSavingRef.current) {
                                                    defaultSavingRef.current = true;
                                                    const promise = setDefault({ template_name: template.name }).finally(() => {
                                                        defaultSavingRef.current = false;
                                                    });
                                                    Toast.Add.promise(promise, {
                                                        loading: t("common.Saving..."),
                                                        error: () => t("errors.Internal server error"),
                                                        success: (updated) => {
                                                            setTemplates((items) =>
                                                                items.map((item) => ({ ...item, is_default: item.name === updated.name }))
                                                            );
                                                            return t("successes.Default project template updated.");
                                                        },
                                                    });
                                                }
                                            }}
                                        >
                                            {t("settings.Save default")}
                                        </Button>
                                    )}
                                    <Button
                                        type="button"
                                        size="sm"
                                        variant="outline"
                                        onClick={() => {
                                            setSelected(template.name);
                                            edit(template);
                                        }}
                                    >
                                        <IconComponent icon="pencil" size="3.5" className="mr-1" />
                                        {t("common.Edit")}
                                    </Button>
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}

            {draft && (
                <form
                    className="space-y-5 rounded-2xl border border-primary/40 bg-card/90 p-5 shadow-md"
                    onSubmit={(event) => {
                        event.preventDefault();
                        void persist();
                    }}
                >
                    <div className="flex items-center justify-between border-b border-border/60 pb-3">
                        <h2 className="text-base font-semibold text-foreground">
                            {draft.uid ? t("settings.interfaceText.Edit named template", { name: draft.name }) : t("settings.New template")}
                        </h2>
                        <Button type="button" variant="ghost" size="sm" onClick={() => setDraft(null)}>
                            <IconComponent icon="x" size="4" />
                        </Button>
                    </div>

                    <div className="grid gap-3 sm:grid-cols-2">
                        <label className="space-y-1 text-sm">
                            <span className="text-muted-foreground">{t("settings.Template name")}</span>
                            <Input
                                aria-label={t("settings.Template name")}
                                value={draft.name}
                                maxLength={100}
                                placeholder={t("settings.interfaceText.Template name example")}
                                disabled={templates.find((template) => template.uid === draft.uid)?.is_builtin}
                                onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                                required
                            />
                        </label>
                        <label className="space-y-1 text-sm">
                            <span className="text-muted-foreground">{t("settings.Template description")}</span>
                            <Input
                                aria-label={t("settings.Template description")}
                                maxLength={4096}
                                placeholder={t("settings.interfaceText.Briefly describe the purpose of this template")}
                                value={draft.description}
                                onChange={(event) => setDraft({ ...draft, description: event.target.value })}
                            />
                        </label>
                    </div>

                    <div className="space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-sm font-medium text-foreground">
                                {t("settings.interfaceText.Board columns", { total: draft.columns.length })}
                            </span>
                            {activeStages.length > 0 && (
                                <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="text-xs text-muted-foreground">{t("settings.interfaceText.Quick add")}</span>
                                    {activeStages.slice(0, 6).map((stage) => {
                                        const stDisplay = metadataDisplay(stage, stage.translations, i18n.language);
                                        return (
                                            <button
                                                key={stage.key}
                                                type="button"
                                                onClick={() =>
                                                    setDraft({
                                                        ...draft,
                                                        columns: [
                                                            ...draft.columns,
                                                            {
                                                                name: stage.name,
                                                                description: stage.description || "",
                                                                workflow_stage: stage.key,
                                                                translations: stage.translations,
                                                            },
                                                        ],
                                                    })
                                                }
                                                className="inline-flex items-center gap-1 rounded-full border border-border/70 bg-muted/50 px-2 py-0.5 text-[11px] font-medium text-foreground hover:border-primary/50 hover:bg-primary/10"
                                            >
                                                <span className="size-1.5 rounded-full" style={{ backgroundColor: stage.color }} />
                                                <span>+ {stDisplay.name}</span>
                                            </button>
                                        );
                                    })}
                                </div>
                            )}
                        </div>

                        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                            {draft.columns.map((column, index) => {
                                const display = language === "en" ? column : (column.translations?.[language] ?? { name: "", description: "" });
                                const updateText = (fields: { name?: string; description?: string }) =>
                                    language === "en"
                                        ? updateColumn(index, fields)
                                        : updateColumn(index, { translations: { ...column.translations, [language]: { ...display, ...fields } } });
                                const matchedStage = column.workflow_stage ? stageByKey.get(column.workflow_stage) : undefined;
                                return (
                                    <fieldset key={index} className="flex flex-col gap-2.5 rounded-xl border border-border/70 bg-background/70 p-3">
                                        <div className="flex items-center justify-between gap-2">
                                            <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-muted-foreground">
                                                <span className="size-2 rounded-full" style={{ backgroundColor: matchedStage?.color || "#64748B" }} />
                                                {t("settings.interfaceText.Column", { index: index + 1 })}
                                            </span>
                                            <div className="flex items-center gap-0.5">
                                                <Button
                                                    type="button"
                                                    variant="ghost"
                                                    size="icon"
                                                    className="size-6"
                                                    disabled={index === 0}
                                                    title={t("settings.Move up")}
                                                    onClick={() => {
                                                        const columns = [...draft.columns];
                                                        [columns[index - 1], columns[index]] = [columns[index], columns[index - 1]];
                                                        setDraft({ ...draft, columns });
                                                    }}
                                                >
                                                    <IconComponent icon="arrow-left" size="3" />
                                                </Button>
                                                <Button
                                                    type="button"
                                                    variant="ghost"
                                                    size="icon"
                                                    className="size-6 text-destructive/80 hover:text-destructive"
                                                    disabled={draft.columns.length === 1}
                                                    title={t("common.Delete")}
                                                    onClick={() => setDraft({ ...draft, columns: draft.columns.filter((_, i) => i !== index) })}
                                                >
                                                    <IconComponent icon="trash-2" size="3" />
                                                </Button>
                                            </div>
                                        </div>
                                        <Input
                                            aria-label={t("settings.Column name")}
                                            placeholder={t("settings.interfaceText.Column name")}
                                            value={display.name}
                                            maxLength={100}
                                            required={language === "en"}
                                            onChange={(event) => updateText({ name: event.target.value })}
                                        />
                                        <select
                                            aria-label={t("common.Workflow stage")}
                                            className="h-9 w-full rounded-md border border-border/70 bg-background px-2 text-xs text-foreground"
                                            value={column.workflow_stage ?? ""}
                                            onChange={(event) => updateColumn(index, { workflow_stage: event.target.value || null })}
                                        >
                                            <option value="">{t("board.Unclassified")}</option>
                                            {column.workflow_stage && !stages.some((stage) => stage.key === column.workflow_stage) && (
                                                <option value={column.workflow_stage}>{column.workflow_stage}</option>
                                            )}
                                            {stages.map((stage) => (
                                                <option
                                                    key={stage.key}
                                                    value={stage.key}
                                                    disabled={!stage.is_active && stage.key !== column.workflow_stage}
                                                >
                                                    {metadataDisplay(stage, stage.translations, i18n.language).name}
                                                </option>
                                            ))}
                                        </select>
                                        <Textarea
                                            aria-label={t("project.Column description")}
                                            placeholder={t("settings.interfaceText.Column guidance")}
                                            rows={2}
                                            value={display.description}
                                            maxLength={4096}
                                            className="text-xs"
                                            onChange={(event) => updateText({ description: event.target.value })}
                                        />
                                    </fieldset>
                                );
                            })}
                            <button
                                type="button"
                                onClick={() =>
                                    setDraft({ ...draft, columns: [...draft.columns, { name: "", description: "", workflow_stage: null }] })
                                }
                                className="flex min-h-36 flex-col items-center justify-center gap-1.5 rounded-xl border border-dashed border-border/80 bg-muted/20 p-4 text-xs font-medium text-muted-foreground transition-colors hover:border-primary/50 hover:bg-primary/5 hover:text-foreground"
                            >
                                <IconComponent icon="plus" size="5" />
                                <span>{t("settings.Add column")}</span>
                            </button>
                        </div>
                    </div>

                    <details className="rounded-xl border border-border/60 bg-background/50 p-3">
                        <summary className="cursor-pointer text-sm font-medium text-foreground">
                            {t("settings.interfaceText.Advanced template options")}
                        </summary>
                        <div className="mt-4 space-y-4">
                            {labelsFailed && (
                                <Button type="button" size="sm" variant="outline" onClick={() => void loadLabels()}>
                                    {t("settings.Default labels")} · {t("common.Retry")}
                                </Button>
                            )}
                            <fieldset className="space-y-2" disabled={!labelsLoaded}>
                                <legend className="text-xs font-semibold text-muted-foreground">{t("settings.Default labels")}</legend>
                                <div className="flex flex-wrap gap-2">
                                    {labels.map((label) => {
                                        const checked = draft.global_label_uids.includes(label.uid);
                                        return (
                                            <label
                                                key={label.uid}
                                                className={cn(
                                                    "inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs transition-colors focus-within:ring-2 focus-within:ring-primary",
                                                    checked
                                                        ? "border-primary bg-primary/15 text-foreground"
                                                        : "border-border/70 bg-card/60 text-muted-foreground"
                                                )}
                                            >
                                                <input
                                                    type="checkbox"
                                                    className="sr-only"
                                                    checked={checked}
                                                    onChange={(event) =>
                                                        setDraft({
                                                            ...draft,
                                                            global_label_uids: event.target.checked
                                                                ? [...draft.global_label_uids, label.uid]
                                                                : draft.global_label_uids.filter((uid) => uid !== label.uid),
                                                        })
                                                    }
                                                />
                                                <span className="size-2 rounded-full" style={{ backgroundColor: label.color }} />
                                                <span>{globalLabelDisplay(label.name, label.description, label, i18n.language).name}</span>
                                            </label>
                                        );
                                    })}
                                </div>
                            </fieldset>

                            {botsFailed && (
                                <Button type="button" size="sm" variant="outline" onClick={() => void loadBots()}>
                                    {t("settings.Default bots")} · {t("common.Retry")}
                                </Button>
                            )}
                            <fieldset className="space-y-2.5 border-t border-border/50 pt-3" disabled={!botsLoaded}>
                                <legend className="text-xs font-semibold text-muted-foreground">{t("settings.Default bots")}</legend>
                                {["project_chat", "editor_chat", "editor_copilot"].map((role) => {
                                    const selectedBot = (draft.internal_bot_uids ?? []).find(
                                        (uid) =>
                                            bots.some((bot) => bot.uid === uid && bot.bot_type === role) ||
                                            editedTemplate?.internal_bot_selections?.some(
                                                (bot) => bot.internal_bot_uid === uid && bot.bot_type === role
                                            )
                                    );
                                    return (
                                        <label key={role} className="grid gap-1 text-xs sm:grid-cols-2 sm:items-center">
                                            <span className="text-muted-foreground">{t(`settings.Template bot role ${role}`)}</span>
                                            <select
                                                className="h-8 min-w-0 rounded-md border border-border/70 bg-background px-2 text-xs"
                                                value={selectedBot ?? ""}
                                                onChange={(event) => {
                                                    const roleUids = new Set([
                                                        ...bots.filter((bot) => bot.bot_type === role).map((bot) => bot.uid),
                                                        ...(editedTemplate?.internal_bot_selections ?? [])
                                                            .filter((bot) => bot.bot_type === role)
                                                            .map((bot) => bot.internal_bot_uid),
                                                    ]);
                                                    setBotsChanged(true);
                                                    const selections = (draft.internal_bot_uids ?? []).filter((uid) => !roleUids.has(uid));
                                                    setDraft({
                                                        ...draft,
                                                        internal_bot_uids: event.target.value ? [...selections, event.target.value] : selections,
                                                    });
                                                }}
                                            >
                                                <option value="">{t("settings.Use solution default")}</option>
                                                {selectedBot && !bots.some((bot) => bot.uid === selectedBot && bot.bot_type === role) && (
                                                    <option value={selectedBot} disabled>
                                                        {t("settings.Unavailable bot")}
                                                    </option>
                                                )}
                                                {bots
                                                    .filter((bot) => bot.bot_type === role)
                                                    .map((bot) => (
                                                        <option key={bot.uid} value={bot.uid}>
                                                            {bot.display_name}
                                                        </option>
                                                    ))}
                                            </select>
                                        </label>
                                    );
                                })}
                            </fieldset>

                            <div className="space-y-2 border-t border-border/50 pt-3">
                                <span className="text-xs font-semibold text-muted-foreground">
                                    {t("settings.interfaceText.Column translation language")}
                                </span>
                                <div className="flex flex-wrap gap-1.5">
                                    {Array.from(new Set(["en", "ko", "ja", "zh", ...languages])).map((code) => (
                                        <Button
                                            key={code}
                                            type="button"
                                            size="sm"
                                            disabled={languages.size >= 30 && !languages.has(code)}
                                            variant={language === code ? "secondary" : "ghost"}
                                            onClick={() => setLanguage(code)}
                                        >
                                            {code}
                                        </Button>
                                    ))}
                                    <Input
                                        className="h-8 max-w-28 text-xs"
                                        aria-label={t("settings.Language code")}
                                        placeholder={t("settings.interfaceText.Language code")}
                                        value={newLanguage}
                                        onChange={(event) => setNewLanguage(event.target.value)}
                                    />
                                    <Button
                                        type="button"
                                        size="sm"
                                        variant="outline"
                                        disabled={
                                            languages.size >= 30 ||
                                            !/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(newLanguage) ||
                                            languages.has(newLanguage)
                                        }
                                        onClick={() => {
                                            setDraft({
                                                ...draft,
                                                columns: draft.columns.map((column) => ({
                                                    ...column,
                                                    translations: { ...column.translations, [newLanguage]: { name: "", description: "" } },
                                                })),
                                            });
                                            setLanguage(newLanguage);
                                            setNewLanguage("");
                                        }}
                                    >
                                        {t("settings.Add language")}
                                    </Button>
                                </div>
                            </div>
                        </div>
                    </details>

                    {error && (
                        <p role="alert" className="text-sm text-destructive">
                            {t("errors.Internal server error")}
                        </p>
                    )}

                    <div className="flex justify-end gap-2 border-t border-border/60 pt-3">
                        <Button type="button" variant="ghost" disabled={isSaving} onClick={() => setDraft(null)}>
                            {t("common.Cancel")}
                        </Button>
                        <Button type="submit" disabled={isSaving}>
                            {t("common.Save")}
                        </Button>
                    </div>
                </form>
            )}

            {selectedTemplate && !draft && (
                <div className="space-y-3 rounded-2xl border border-border/70 bg-card/50 p-5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                            <h2 className="text-base font-semibold text-foreground">
                                {t("settings.interfaceText.Template preview", { name: selectedTemplate.name })}
                            </h2>
                            <p className="text-xs text-muted-foreground">{t("settings.interfaceText.New board preview")}</p>
                        </div>
                        <span className="rounded-full border border-border/70 bg-muted/60 px-2.5 py-0.5 text-xs text-muted-foreground">
                            {t("settings.interfaceText.Column count", { total: selectedTemplate.columns.length })}
                        </span>
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
                        {selectedTemplate.columns.map((name, index) => {
                            const definition = selectedTemplate.column_definitions?.[index];
                            const stage = definition?.workflow_stage ? stageByKey.get(definition.workflow_stage) : undefined;
                            const display = metadataDisplay(
                                { name, description: selectedTemplate.column_descriptions?.[index] ?? "" },
                                definition?.translations,
                                i18n.language
                            );
                            return (
                                <div
                                    key={`${index}-${name}`}
                                    className="flex flex-col gap-2 rounded-xl border border-border/70 bg-background/80 p-3.5"
                                    style={{ borderTopWidth: "3px", borderTopColor: stage?.color || "#64748B" }}
                                >
                                    <div className="flex items-center justify-between gap-1">
                                        <span className="truncate text-sm font-semibold text-foreground">{display.name}</span>
                                        <span className="font-mono text-[11px] text-muted-foreground">#{index + 1}</span>
                                    </div>
                                    <p className="text-xs leading-relaxed text-muted-foreground">
                                        {display.description || t("project.No column description")}
                                    </p>
                                </div>
                            );
                        })}
                    </div>
                </div>
            )}
        </section>
    );
}

export default ProjectTemplatesPage;
