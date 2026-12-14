import { formatNumber } from "@/core/utils/LocaleFormat";
import { metadataDisplay } from "@/core/utils/MetadataDisplay";
import { useEffect, useId, useRef, useState } from "react";
import { isAxiosError } from "axios";
import { useTranslation } from "react-i18next";
import Dialog from "@/components/base/Dialog";
import Button from "@/components/base/Button";
import Input from "@/components/base/Input";
import ColorPicker from "@/components/base/ColorPicker";
import Textarea from "@/components/base/Textarea";
import Sheet from "@/components/base/Sheet";
import Tabs from "@/components/base/Tabs";
import WorkflowEffectHistory from "./WorkflowEffectHistory";
import WorkflowRuleEditor, { workflowRulesValid } from "./WorkflowRuleEditor";
import Toast from "@/components/base/Toast";
import { api } from "@/core/helpers/Api";
import { AuthUser } from "@/core/models";
import { SettingRole } from "@/core/models/roles";
import useRoleActionFilter from "@/core/hooks/useRoleActionFilter";
import { usePageHeader } from "@/core/providers/PageHeaderProvider";
import {
    IWorkflowStage,
    IWorkflowBotOptions,
    IWorkflowRuleCatalog,
    TWorkflowInput,
    useWorkflowStages,
} from "@/controllers/api/settings/workflowStages/useWorkflowStages";

const LANGUAGES: Record<string, string> = { en: "English", ko: "한국어", ja: "日本語", zh: "中文" };
const blank = (): TWorkflowInput => ({
    key: "",
    name: "",
    description: "",
    color: "#64748B",
    order: 0,
    counts_as_completed: false,
    active_queue_policy: "conditional",
    overdue_policy: "normal",
    confirm_descendant_move: false,
    rules: [],
    translations: Object.fromEntries(Object.keys(LANGUAGES).map((key) => [key, { name: "", description: "" }])),
});

export default function WorkflowStagesPage({ currentUser }: { currentUser: AuthUser.TModel }) {
    const [t, i18n] = useTranslation();
    const { hasRoleAction } = useRoleActionFilter(currentUser.useField("setting_role_actions"));
    const { setPageAliasRef } = usePageHeader();
    const { load, save, deactivate } = useWorkflowStages();
    const [botOptions, setBotOptions] = useState<IWorkflowBotOptions>({ bots: [], schedules: [] });
    const [botOptionsError, setBotOptionsError] = useState(false);
    const [ruleCatalog, setRuleCatalog] = useState<IWorkflowRuleCatalog | null>(null);
    useEffect(() => {
        if (!hasRoleAction(SettingRole.EAction.WorkflowStageRead)) return;
        let disposed = false;
        const lang = (i18n.resolvedLanguage ?? i18n.language ?? "ko").split("-")[0]?.toLowerCase() ?? "ko";
        api.get<IWorkflowRuleCatalog>("/settings/workflow-stages/rule-catalog", { params: { locale: lang } })
            .then((response) => {
                if (!disposed && Array.isArray(response.data?.presets)) setRuleCatalog(response.data);
            })
            .catch(() => {
                // Non-fatal: manual editing still works without catalog presets
            });
        return () => {
            disposed = true;
        };
    }, [currentUser.uid, i18n.resolvedLanguage, i18n.language]);
    useEffect(() => {
        if (!hasRoleAction(SettingRole.EAction.BotRead)) return;
        let disposed = false;
        api.get<IWorkflowBotOptions>("/settings/workflow-stages/bot-options")
            .then((response) => {
                if (!disposed) {
                    if (Array.isArray(response.data.bots) && Array.isArray(response.data.schedules)) setBotOptions(response.data);
                    else setBotOptionsError(true);
                }
            })
            .catch(() => {
                if (!disposed) setBotOptionsError(true);
            });
        return () => {
            disposed = true;
        };
    }, [currentUser.uid]);
    const [stages, setStages] = useState<IWorkflowStage[]>([]);
    const [draft, setDraft] = useState<TWorkflowInput>(blank);
    const [opened, setOpened] = useState(false);
    const [tab, setTab] = useState("settings");
    const tabID = useId();
    const [pickerContainer, setPickerContainer] = useState<HTMLDivElement | null>(null);
    const [dirty, setDirty] = useState(false);
    const [conflict, setConflict] = useState(false);
    const [confirmation, setConfirmation] = useState<{ kind: "deactivate" | "close" } | { kind: "select"; stage?: IWorkflowStage } | null>(null);
    const [error, setError] = useState(false);
    const defaultEditorLanguage = (() => {
        const base = (i18n.resolvedLanguage ?? i18n.language ?? "en").split("-")[0]?.toLowerCase() ?? "en";
        return base in LANGUAGES ? base : "en";
    })();
    const [language, setLanguage] = useState(defaultEditorLanguage);
    const [newLanguage, setNewLanguage] = useState("");
    const writingRef = useRef(false);
    const busy = save.isPending || deactivate.isPending;
    const canSave =
        !draft.key.startsWith("app.") &&
        hasRoleAction(draft.uid ? SettingRole.EAction.WorkflowStageUpdate : SettingRole.EAction.WorkflowStageCreate);
    const reload = async () => {
        setError(false);
        try {
            const result = await load.refetch();
            if (result.error) throw result.error;
            setStages(result.data ?? []);
        } catch {
            setError(true);
        }
    };
    useEffect(() => {
        setPageAliasRef.current(t("settings.Workflow stages"));
    }, [setPageAliasRef, t]);
    useEffect(() => {
        if (load.data) setStages(load.data);
        setError(load.isError);
    }, [load.data, load.isError]);
    const applySelection = (stage?: IWorkflowStage) => {
        const {
            uid,
            key,
            name,
            description,
            color,
            order,
            counts_as_completed,
            active_queue_policy,
            overdue_policy,
            confirm_descendant_move,
            rules,
            translations,
        } = stage ?? { ...blank(), uid: undefined };
        setDraft({
            uid,
            expected_revision: stage?.revision,
            key,
            name,
            description,
            color,
            order,
            counts_as_completed,
            active_queue_policy,
            overdue_policy,
            confirm_descendant_move,
            rules: structuredClone(rules),
            translations: { ...blank().translations, ...translations, en: { name, description } },
        });
        setLanguage(defaultEditorLanguage);
        setTab("settings");
        setDirty(false);
        setConflict(false);
        setOpened(true);
    };
    const select = (stage?: IWorkflowStage) => {
        if (dirty) setConfirmation({ kind: "select", stage });
        else applySelection(stage);
    };
    const edit = (fields: Partial<TWorkflowInput>) => {
        setDraft((item) => ({ ...item, ...fields }));
        setDirty(true);
    };
    const editText = (field: "name" | "description", value: string) => {
        if (language === "en") edit({ [field]: value });
        else edit({ translations: { ...draft.translations, [language]: { ...draft.translations[language], [field]: value } } });
    };
    const replace = (stage: IWorkflowStage) =>
        setStages((items) =>
            [...items.filter((item) => item.uid !== stage.uid), stage].sort((a, b) => a.order - b.order || a.key.localeCompare(b.key))
        );
    const submit = async () => {
        if (!canSave || writingRef.current || !workflowRulesValid(draft.rules)) return;
        writingRef.current = true;
        try {
            const stage = await save.mutateAsync(draft);
            replace(stage);
            const { is_active: _, is_builtin: __, used_column_count: ___, revision, ...input } = stage;
            setDraft({ ...input, expected_revision: revision });
            setDirty(false);
            setConflict(false);
            Toast.Add.success(t("settings.Workflow stage saved"));
        } catch (error) {
            if (isAxiosError(error) && error.response?.status === 409) setConflict(true);
            else Toast.Add.error(t("errors.Internal server error"));
        } finally {
            writingRef.current = false;
        }
    };
    const disable = async () => {
        if (!draft.uid || writingRef.current || !hasRoleAction(SettingRole.EAction.WorkflowStageDeactivate)) return;
        writingRef.current = true;
        try {
            replace(await deactivate.mutateAsync({ uid: draft.uid, expected_revision: draft.expected_revision }));
            setDirty(false);
            setOpened(false);
        } catch (error) {
            if (isAxiosError(error) && error.response?.status === 409) setConflict(true);
            else Toast.Add.error(t("errors.Internal server error"));
        } finally {
            writingRef.current = false;
        }
    };
    const text = language === "en" ? draft : draft.translations[language];
    const selected = stages.find((stage) => stage.uid === draft.uid);
    return (
        <section className="min-w-0 space-y-6">
            <header className="flex flex-wrap items-start justify-between gap-4 border-b border-border/60 pb-5">
                <div className="min-w-0 space-y-1">
                    <h1 className="text-2xl font-semibold tracking-tight text-foreground">{t("settings.Workflow stages")}</h1>
                    <p className="max-w-2xl text-sm leading-relaxed text-muted-foreground">
                        {t("settings.Shared workflow meaning, independent of column names.")}
                    </p>
                </div>
                {hasRoleAction(SettingRole.EAction.WorkflowStageCreate) && (
                    <Button variant="default" onClick={() => select()} className="shrink-0">
                        {t("settings.New stage")}
                    </Button>
                )}
            </header>
            {error ? (
                <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/30 bg-destructive/5 p-4 text-sm">
                    <p className="font-medium text-foreground">{t("settings.Could not load workflow stages")}</p>
                    <Button variant="outline" size="sm" onClick={() => void reload()}>
                        {t("common.Retry")}
                    </Button>
                </div>
            ) : load.isLoading ? (
                <div className="grid gap-3.5 sm:grid-cols-2 xl:grid-cols-3">
                    <p className="text-sm text-muted-foreground">{t("common.Loading...")}</p>
                </div>
            ) : (
                <div className="space-y-6">
                    {(
                        [
                            {
                                id: "builtin",
                                title: "랭보드 기본 내장 워크플로",
                                subtitle: "랭보드 및 모든 앱이 기본 전제로 사용하는 핵심 단계입니다. 삭제·비활성화할 수 없습니다.",
                                items: stages.filter((stage) => stage.is_builtin),
                            },
                            {
                                id: "app",
                                title: "앱 소유 워크플로",
                                subtitle: "설치된 랭보드 앱이 정의한 전용 단계입니다. 소유 앱에서 관리되며 여기서는 읽기 전용으로 표시됩니다.",
                                items: stages.filter((stage) => !stage.is_builtin && stage.key.startsWith("app.")),
                            },
                            {
                                id: "custom",
                                title: "사용자 정의 워크플로",
                                subtitle: "조직 또는 팀에서 수동으로 추가한 워크플로 단계입니다.",
                                items: stages.filter((stage) => !stage.is_builtin && !stage.key.startsWith("app.")),
                            },
                        ] as const
                    )
                        .filter((group) => group.items.length > 0 || group.id === "builtin")
                        .map((group) => (
                            <section key={group.id} className="space-y-3" aria-label={group.title}>
                                <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border/60 pb-2">
                                    <div className="space-y-0.5">
                                        <h2 className="flex items-center gap-2 text-sm font-semibold text-foreground">
                                            <span>{group.title}</span>
                                            <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                                                {group.items.length}
                                            </span>
                                        </h2>
                                        <p className="text-xs text-muted-foreground">{group.subtitle}</p>
                                    </div>
                                </div>
                                <div className="grid gap-3.5 sm:grid-cols-2 xl:grid-cols-3">
                                    {group.items.map((stage) => {
                                        const displayName = metadataDisplay(stage, stage.translations, i18n.resolvedLanguage ?? i18n.language).name;
                                        const safeColor = /^#[0-9a-fA-F]{6}$/.test(stage.color) ? stage.color : "#64748B";
                                        const appMatch = stage.key.match(/^app\.([^.]+)\./);
                                        const ownerAppKey = appMatch?.[1];
                                        return (
                                            <button
                                                key={stage.uid}
                                                type="button"
                                                onClick={() => select(stage)}
                                                className={`group relative flex w-full min-w-0 flex-col overflow-hidden rounded-xl border border-border/80 bg-card py-4 pl-5 pr-4 text-left shadow-sm transition-all duration-150 hover:-translate-y-0.5 hover:border-foreground/25 hover:bg-card/90 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 ${
                                                    stage.is_active ? "" : "opacity-70"
                                                }`}
                                            >
                                                <span
                                                    aria-hidden="true"
                                                    className="absolute inset-y-0 left-0 w-1.5 transition-all group-hover:w-2"
                                                    style={{ backgroundColor: safeColor }}
                                                />
                                                <div className="flex w-full min-w-0 items-start justify-between gap-2">
                                                    <div className="min-w-0 flex-1">
                                                        <div className="flex items-center gap-2">
                                                            <span
                                                                aria-hidden="true"
                                                                className="size-2.5 shrink-0 rounded-full ring-2 ring-background"
                                                                style={{ backgroundColor: safeColor }}
                                                            />
                                                            <span className="min-w-0 break-words text-sm font-semibold leading-snug text-foreground">
                                                                {displayName}
                                                            </span>
                                                        </div>
                                                        <p className="mt-1 truncate font-mono text-[11px] text-muted-foreground">{stage.key}</p>
                                                    </div>
                                                    <div className="flex shrink-0 flex-col items-end gap-1">
                                                        <span
                                                            className={`inline-flex shrink-0 items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                                                                stage.is_active
                                                                    ? "border-emerald-500/25 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400"
                                                                    : "border-border bg-muted text-muted-foreground"
                                                            }`}
                                                        >
                                                            {stage.is_active ? t("settings.Active") : t("settings.Inactive")}
                                                        </span>
                                                        {stage.is_builtin && (
                                                            <span className="inline-flex items-center rounded-md border border-primary/30 bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                                                                {t("settings.interfaceText.Builtin")}
                                                            </span>
                                                        )}
                                                        {ownerAppKey && (
                                                            <span className="inline-flex items-center rounded-md border border-sky-500/30 bg-sky-500/10 px-1.5 py-0.5 text-[10px] font-medium text-sky-400">
                                                                {t("settings.interfaceText.Workflow owner", { app: ownerAppKey })}
                                                            </span>
                                                        )}
                                                    </div>
                                                </div>
                                                <div className="mt-3 flex flex-wrap items-center gap-1.5">
                                                    <span className="inline-flex items-center rounded-md bg-muted/60 px-2 py-0.5 text-xs text-muted-foreground">
                                                        {t("settings.Columns using this stage")}:{" "}
                                                        <span className="ml-1 font-medium text-foreground">
                                                            {formatNumber(stage.used_column_count ?? 0, i18n.language)}
                                                        </span>
                                                    </span>
                                                    <span className="inline-flex items-center rounded-md bg-muted/60 px-2 py-0.5 text-xs text-muted-foreground">
                                                        {t("settings.Workflow rules")}:{" "}
                                                        <span className="ml-1 font-medium text-foreground">
                                                            {formatNumber(stage.rules.length, i18n.language)}
                                                        </span>
                                                    </span>
                                                </div>
                                                <div className="mt-3 flex flex-wrap gap-1.5 border-t border-border/50 pt-2.5 text-[11px]">
                                                    {stage.counts_as_completed && (
                                                        <span className="inline-flex items-center rounded-full border border-emerald-500/25 bg-emerald-500/10 px-2 py-0.5 font-medium text-emerald-700 dark:text-emerald-400">
                                                            {t("settings.Completed")}
                                                        </span>
                                                    )}
                                                    <span className="inline-flex items-center rounded-full border border-border/80 bg-background/70 px-2 py-0.5 text-muted-foreground">
                                                        {t(`settings.Queue ${stage.active_queue_policy}`)}
                                                    </span>
                                                    {stage.overdue_policy === "suppress" && (
                                                        <span className="inline-flex items-center rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 font-medium text-amber-700 dark:text-amber-400">
                                                            {t("settings.Hide overdue")}
                                                        </span>
                                                    )}
                                                    {stage.confirm_descendant_move && (
                                                        <span className="inline-flex items-center rounded-full border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 font-medium text-sky-700 dark:text-sky-400">
                                                            {t("settings.Move confirmation")}
                                                        </span>
                                                    )}
                                                </div>
                                            </button>
                                        );
                                    })}
                                </div>
                            </section>
                        ))}
                </div>
            )}
            <Sheet.Root
                open={opened}
                onOpenChange={(value) => {
                    if (busy) return;
                    if (!value && dirty) {
                        setConfirmation({ kind: "close" });
                        return;
                    }
                    setOpened(value);
                    if (!value) setDirty(false);
                }}
            >
                <Sheet.Content
                    ref={setPickerContainer}
                    side="right"
                    className="flex h-full w-full flex-col gap-0 overflow-hidden bg-background p-0 text-foreground sm:max-w-2xl"
                >
                    <Tabs.Provider value={tab} onValueChange={setTab}>
                        <div className="shrink-0 border-b border-border/80 bg-background px-5 pb-4 pt-6 sm:px-6">
                            <Sheet.Header className="space-y-1 pr-8 text-left">
                                <div className="flex min-w-0 items-center gap-2.5">
                                    <span
                                        aria-hidden="true"
                                        className="size-3 shrink-0 rounded-full ring-2 ring-border"
                                        style={{ backgroundColor: /^#[0-9a-fA-F]{6}$/.test(draft.color) ? draft.color : "#64748B" }}
                                    />
                                    <Sheet.Title className="min-w-0 break-words text-lg font-semibold text-foreground">
                                        {draft.uid ? draft.name : t("settings.New stage")}
                                    </Sheet.Title>
                                </div>
                                {draft.uid && draft.key && (
                                    <p className="truncate pl-5 font-mono text-xs text-muted-foreground">{draft.key}</p>
                                )}
                                <Sheet.Description className="text-xs leading-relaxed text-muted-foreground">
                                    {t("settings.Machine keys remain fixed after creation.")}
                                </Sheet.Description>
                            </Sheet.Header>
                            <Tabs.List
                                className="mt-4"
                                role="tablist"
                                aria-label={t("settings.Workflow stage views")}
                                onKeyDown={(event) => {
                                    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
                                    event.preventDefault();
                                    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>("[role=tab]:not(:disabled)")];
                                    const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
                                    const next =
                                        event.key === "Home"
                                            ? 0
                                            : event.key === "End"
                                              ? buttons.length - 1
                                              : (index + (event.key === "ArrowRight" ? 1 : -1) + buttons.length) % buttons.length;
                                    buttons[next]?.focus();
                                    buttons[next]?.click();
                                }}
                            >
                                <Tabs.Trigger
                                    value="settings"
                                    role="tab"
                                    id={`${tabID}-settings`}
                                    aria-controls={`${tabID}-settings-panel`}
                                    aria-selected={tab === "settings"}
                                    tabIndex={tab === "settings" ? 0 : -1}
                                >
                                    {t("settings.Settings")}
                                </Tabs.Trigger>
                                <Tabs.Trigger
                                    value="history"
                                    role="tab"
                                    id={`${tabID}-history`}
                                    aria-controls={`${tabID}-history-panel`}
                                    aria-selected={tab === "history"}
                                    tabIndex={tab === "history" ? 0 : -1}
                                    disabled={!draft.uid || busy}
                                >
                                    {t("settings.History")}
                                </Tabs.Trigger>
                            </Tabs.List>
                        </div>
                        <Tabs.Content
                            value="settings"
                            role="tabpanel"
                            id={`${tabID}-settings-panel`}
                            aria-labelledby={`${tabID}-settings`}
                            className="flex min-h-0 flex-1 flex-col overflow-hidden"
                        >
                            <form
                                className="flex min-h-0 flex-1 flex-col overflow-hidden"
                                onSubmit={(event) => {
                                    event.preventDefault();
                                    void submit();
                                }}
                            >
                                <div className="min-w-0 flex-1 space-y-5 overflow-y-auto px-5 py-5 sm:px-6">
                                    <div className="space-y-4 rounded-xl border border-border/80 bg-card/50 p-4">
                                        <label className="block space-y-1.5 text-sm font-medium text-foreground">
                                            <span>{t("settings.Machine key")}</span>
                                            <Input
                                                value={draft.key}
                                                required
                                                pattern="[a-z][a-z0-9_]{0,63}"
                                                disabled={!!draft.uid || !canSave || busy}
                                                className="h-9 rounded-md border border-input bg-background px-3 font-mono text-sm"
                                                onChange={(event) => edit({ key: event.target.value })}
                                            />
                                        </label>
                                        <div className="space-y-3 border-t border-border/60 pt-3">
                                            <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("settings.Languages")}>
                                                {Object.keys(draft.translations).map((key) => (
                                                    <Button
                                                        type="button"
                                                        size="sm"
                                                        variant={language === key ? "secondary" : "ghost"}
                                                        className={
                                                            language === key
                                                                ? "h-7 rounded-full border border-border bg-secondary px-3 text-xs font-medium text-secondary-foreground"
                                                                : "h-7 rounded-full border border-transparent px-3 text-xs text-muted-foreground hover:border-border/70 hover:text-foreground"
                                                        }
                                                        key={key}
                                                        onClick={() => setLanguage(key)}
                                                    >
                                                        {LANGUAGES[key] ?? key}
                                                    </Button>
                                                ))}
                                            </div>
                                            <label className="block space-y-1.5 text-sm font-medium text-foreground">
                                                <span>{t("settings.Stage name")}</span>
                                                <Input
                                                    value={text?.name ?? ""}
                                                    required={language === "en"}
                                                    maxLength={100}
                                                    disabled={!canSave || busy}
                                                    className="h-9 rounded-md border border-input bg-background px-3 text-sm"
                                                    onChange={(event) => editText("name", event.target.value)}
                                                />
                                            </label>
                                            <label className="block space-y-1.5 text-sm font-medium text-foreground">
                                                <span>{t("settings.Stage description")}</span>
                                                <Textarea
                                                    aria-label={t("settings.Stage description")}
                                                    value={text?.description ?? ""}
                                                    maxLength={4000}
                                                    rows={3}
                                                    disabled={!canSave || busy}
                                                    className="rounded-md border border-input bg-background px-3 py-2 text-sm"
                                                    onChange={(event) => editText("description", event.target.value)}
                                                />
                                            </label>
                                            <div className="flex flex-col gap-2 pt-1 sm:flex-row sm:items-center">
                                                <Input
                                                    aria-label={t("settings.Language code")}
                                                    placeholder="fr"
                                                    value={newLanguage}
                                                    className="h-9 min-w-0 flex-1 rounded-md border border-input bg-background px-3 font-mono text-sm sm:max-w-44"
                                                    onChange={(event) => setNewLanguage(event.target.value)}
                                                    disabled={!canSave || busy}
                                                />
                                                <Button
                                                    type="button"
                                                    variant="outline"
                                                    size="sm"
                                                    className="h-9 shrink-0 px-3"
                                                    disabled={
                                                        !canSave ||
                                                        busy ||
                                                        Object.keys(draft.translations).length >= 30 ||
                                                        !/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(newLanguage) ||
                                                        !!draft.translations[newLanguage]
                                                    }
                                                    onClick={() => {
                                                        edit({ translations: { ...draft.translations, [newLanguage]: { name: "", description: "" } } });
                                                        setLanguage(newLanguage);
                                                        setNewLanguage("");
                                                    }}
                                                >
                                                    {t("settings.Add language")}
                                                </Button>
                                            </div>
                                            <p className="text-xs text-muted-foreground">
                                                {t("settings.English is the default and fallback language.")}
                                            </p>
                                        </div>
                                    </div>
                                    <div className="space-y-4 rounded-xl border border-border/80 bg-card/50 p-4">
                                        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                                            <div className="min-w-0 space-y-1.5 text-sm font-medium text-foreground">
                                                <span>{t("settings.Color")}</span>
                                                <div className="flex items-center gap-2">
                                                    <ColorPicker
                                                        portalContainer={pickerContainer}
                                                        type="button"
                                                        aria-label={t("settings.Color")}
                                                        value={/^#[0-9a-fA-F]{6}$/.test(draft.color) ? draft.color : "#64748B"}
                                                        isValidating={!canSave || busy}
                                                        popoverContentAlign="start"
                                                        onSave={(color, close) => {
                                                            if (!/^#[0-9a-fA-F]{6}$/.test(color)) return;
                                                            edit({ color });
                                                            close();
                                                        }}
                                                    />
                                                    <Input
                                                        aria-label={t("settings.Color hex code")}
                                                        value={draft.color}
                                                        maxLength={7}
                                                        pattern="#[0-9a-fA-F]{6}"
                                                        disabled={!canSave || busy}
                                                        className="h-9 w-28 rounded-md border border-input bg-background px-3 font-mono text-xs uppercase"
                                                        onChange={(event) => edit({ color: event.target.value })}
                                                    />
                                                </div>
                                            </div>
                                            <label className="block min-w-0 space-y-1.5 text-sm font-medium text-foreground">
                                                <span>{t("settings.Order")}</span>
                                                <Input
                                                    type="number"
                                                    min={0}
                                                    max={100000}
                                                    value={draft.order}
                                                    disabled={!canSave || busy}
                                                    className="h-9 rounded-md border border-input bg-background px-3 text-sm"
                                                    onChange={(event) => edit({ order: Number(event.target.value) })}
                                                />
                                            </label>
                                        </div>
                                    </div>
                                    <fieldset disabled={!canSave || busy} className="space-y-3 rounded-xl border border-border/80 bg-card/50 p-4">
                                        <legend className="px-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                                            {t("settings.Stage policy")}
                                        </legend>
                                        <label className="flex cursor-pointer items-center gap-3 rounded-lg border border-border/60 bg-background/60 px-3 py-2.5 text-sm text-foreground transition-colors hover:bg-muted/40">
                                            <input
                                                type="checkbox"
                                                className="size-4 shrink-0 rounded border-input accent-primary"
                                                checked={draft.counts_as_completed}
                                                onChange={(event) => edit({ counts_as_completed: event.target.checked })}
                                            />
                                            <span className="min-w-0 break-words">{t("settings.Count as completed")}</span>
                                        </label>
                                        <label className="block space-y-1.5 rounded-lg border border-border/60 bg-background/60 px-3 py-2.5 text-sm font-medium text-foreground">
                                            <span>{t("settings.Active queue")}</span>
                                            <select
                                                aria-label={t("settings.Active queue")}
                                                className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm font-normal text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                                value={draft.active_queue_policy}
                                                onChange={(event) =>
                                                    edit({ active_queue_policy: event.target.value as TWorkflowInput["active_queue_policy"] })
                                                }
                                            >
                                                {["include", "exclude", "conditional"].map((value) => (
                                                    <option key={value} value={value}>
                                                        {t(`settings.Queue ${value}`)}
                                                    </option>
                                                ))}
                                            </select>
                                        </label>
                                        <label className="flex cursor-pointer items-center gap-3 rounded-lg border border-border/60 bg-background/60 px-3 py-2.5 text-sm text-foreground transition-colors hover:bg-muted/40">
                                            <input
                                                type="checkbox"
                                                className="size-4 shrink-0 rounded border-input accent-primary"
                                                checked={draft.overdue_policy === "suppress"}
                                                onChange={(event) => edit({ overdue_policy: event.target.checked ? "suppress" : "normal" })}
                                            />
                                            <span className="min-w-0 break-words">{t("settings.Hide overdue")}</span>
                                        </label>
                                    </fieldset>
                                    <fieldset disabled={!canSave || busy} className="space-y-3 rounded-xl border border-border/80 bg-card/50 p-4">
                                        <legend className="px-1.5 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                                            {t("settings.Move confirmation")}
                                        </legend>
                                        <label className="flex cursor-pointer items-center gap-3 rounded-lg border border-border/60 bg-background/60 px-3 py-2.5 text-sm text-foreground transition-colors hover:bg-muted/40">
                                            <input
                                                type="checkbox"
                                                className="size-4 shrink-0 rounded border-input accent-primary"
                                                checked={draft.confirm_descendant_move}
                                                onChange={(event) => edit({ confirm_descendant_move: event.target.checked })}
                                            />
                                            <span className="min-w-0 break-words">
                                                {t("settings.Ask to move descendants when a root card enters this stage")}
                                            </span>
                                        </label>
                                    </fieldset>
                                    <WorkflowRuleEditor
                                        rules={draft.rules}
                                        onChange={(rules) => edit({ rules })}
                                        disabled={!canSave || busy}
                                        botOptions={botOptions}
                                        botOptionsError={botOptionsError}
                                        canReadBots={hasRoleAction(SettingRole.EAction.BotRead)}
                                        stageKey={draft.key}
                                        stageName={
                                            selected
                                                ? metadataDisplay(selected, selected.translations, i18n.resolvedLanguage ?? i18n.language).name
                                                : draft.name
                                        }
                                        catalog={ruleCatalog}
                                    />
                                    {conflict && (
                                        <div
                                            role="alert"
                                            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/40 bg-destructive/5 p-3.5 text-sm text-foreground"
                                        >
                                            <p className="min-w-0 flex-1 break-words">
                                                {t("settings.This stage changed elsewhere. Your draft is preserved. Reload before saving.")}
                                            </p>
                                            <Button
                                                type="button"
                                                variant="outline"
                                                size="sm"
                                                disabled={busy}
                                                onClick={async () => {
                                                    const result = await load.refetch();
                                                    const latest = result.data?.find((stage) => stage.uid === draft.uid);
                                                    if (result.error || !latest) Toast.Add.error(t("errors.Internal server error"));
                                                    else setConfirmation({ kind: "select", stage: latest });
                                                }}
                                            >
                                                {t("common.Refresh")}
                                            </Button>
                                        </div>
                                    )}
                                </div>
                                <div className="shrink-0 border-t border-border bg-background/95 px-5 py-3 backdrop-blur sm:px-6">
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                        {selected?.is_builtin ? (
                                            <span className="inline-flex items-center rounded-md border border-border/70 bg-muted/60 px-2.5 py-1 text-xs text-muted-foreground">
                                                {t("settings.interfaceText.Protected workflow")}
                                            </span>
                                        ) : selected?.key?.startsWith("app.") ? (
                                            <span className="inline-flex items-center rounded-md border border-sky-500/30 bg-sky-500/10 px-2.5 py-1 text-xs text-sky-400">
                                                {t("settings.interfaceText.Protected app workflow")}
                                            </span>
                                        ) : selected?.is_active && hasRoleAction(SettingRole.EAction.WorkflowStageDeactivate) ? (
                                            <Button
                                                type="button"
                                                variant="outline"
                                                className="border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive"
                                                disabled={busy}
                                                onClick={() => setConfirmation({ kind: "deactivate" })}
                                            >
                                                {t("settings.Deactivate")}
                                            </Button>
                                        ) : (
                                            <span />
                                        )}
                                        <Button
                                            type="submit"
                                            className="ml-auto"
                                            disabled={!canSave || busy || !dirty || !workflowRulesValid(draft.rules)}
                                        >
                                            {busy ? t("common.Loading...") : t("common.Save")}
                                        </Button>
                                    </div>
                                </div>
                            </form>
                        </Tabs.Content>
                        <Tabs.Content
                            value="history"
                            role="tabpanel"
                            id={`${tabID}-history-panel`}
                            aria-labelledby={`${tabID}-history`}
                            className="min-h-0 flex-1 overflow-y-auto px-5 py-5 sm:px-6"
                        >
                            {draft.uid && (
                                <WorkflowEffectHistory
                                    key={`${currentUser.uid}:${draft.uid}`}
                                    stageUID={draft.uid}
                                    actorUID={currentUser.uid}
                                    canRead={hasRoleAction(SettingRole.EAction.WorkflowStageRead)}
                                />
                            )}
                        </Tabs.Content>
                    </Tabs.Provider>
                </Sheet.Content>
            </Sheet.Root>
            <Dialog.Root
                open={confirmation !== null}
                onOpenChange={(value) => {
                    if (!value) setConfirmation(null);
                }}
            >
                <Dialog.Content className="bg-background text-foreground">
                    <Dialog.Header>
                        <Dialog.Title>
                            {confirmation?.kind === "deactivate" ? t("settings.Deactivate") : t("settings.Discard unsaved changes?")}
                        </Dialog.Title>
                        <Dialog.Description>
                            {confirmation?.kind === "deactivate"
                                ? t("settings.Deactivate this stage? Existing bindings are preserved.")
                                : t("settings.Discard unsaved changes?")}
                        </Dialog.Description>
                    </Dialog.Header>
                    <Dialog.Footer>
                        <Button variant="outline" onClick={() => setConfirmation(null)}>
                            {t("common.Cancel")}
                        </Button>
                        <Button
                            variant={confirmation?.kind === "deactivate" ? "destructive" : "default"}
                            onClick={() => {
                                const action = confirmation;
                                setConfirmation(null);
                                if (action?.kind === "deactivate") void disable();
                                else if (action?.kind === "select") applySelection(action.stage);
                                else if (action?.kind === "close") {
                                    setOpened(false);
                                    setDirty(false);
                                }
                            }}
                        >
                            {confirmation?.kind === "deactivate" ? t("settings.Deactivate") : t("settings.Discard changes")}
                        </Button>
                    </Dialog.Footer>
                </Dialog.Content>
            </Dialog.Root>
        </section>
    );
}
