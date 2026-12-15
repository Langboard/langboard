import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import Button from "@/components/base/Button";
import Input from "@/components/base/Input";
import Textarea from "@/components/base/Textarea";
import IconComponent from "@/components/base/IconComponent";
import Toast from "@/components/base/Toast";
import { api } from "@/core/helpers/Api";
import useRoleActionFilter from "@/core/hooks/useRoleActionFilter";
import { SettingRole } from "@/core/models/roles";
import { useAppSetting } from "@/core/providers/AppSettingProvider";
import { usePageHeader } from "@/core/providers/PageHeaderProvider";
import GlobalRelationshipExport from "@/pages/SettingsPage/components/relationships/GlobalRelationshipExport";
import GlobalRelationshipImport from "@/pages/SettingsPage/components/relationships/GlobalRelationshipImport";
import { cn } from "@/core/utils/ComponentUtils";

const LANGUAGES: Record<string, string> = { en: "English", ko: "한국어", ja: "日本語", zh: "中文" };

interface IRelationshipTranslation {
    parent_name?: string;
    child_name?: string;
    description?: string;
}

interface IGlobalRelationshipItem {
    uid: string;
    parent_name: string;
    child_name: string;
    description: string;
    machine_semantic?: string | null;
    is_system_default?: boolean;
    is_active?: boolean;
    translations?: Record<string, IRelationshipTranslation>;
}

interface IRelationshipDraft {
    uid?: string;
    parent_name: string;
    child_name: string;
    description: string;
    machine_semantic?: string | null;
    is_system_default?: boolean;
    translations: Record<string, IRelationshipTranslation>;
}

const blankDraft = (): IRelationshipDraft => ({
    parent_name: "",
    child_name: "",
    description: "",
    is_system_default: false,
    translations: Object.fromEntries(Object.keys(LANGUAGES).map((key) => [key, { parent_name: "", child_name: "", description: "" }])),
});

const SEMANTIC_LABEL: Record<string, string> = {
    contains: "포함 · 계층",
    blocks: "선행 · 차단",
    references: "참고 · 연관",
    relates: "참고 · 연관",
};

function localizedRel(item: IGlobalRelationshipItem, lang: string) {
    const code = lang.split("-")[0]?.toLowerCase() ?? "en";
    const entry = item.translations?.[lang] ?? item.translations?.[code];
    return {
        parent_name: entry?.parent_name?.trim() || item.parent_name,
        child_name: entry?.child_name?.trim() || item.child_name,
        description: entry?.description?.trim() || item.description,
    };
}

export default function GlobalRelationshipsPage() {
    const { setPageAliasRef } = usePageHeader();
    const [t, i18n] = useTranslation();
    const { currentUser } = useAppSetting();
    const settingRoleActions = currentUser.useField("setting_role_actions");
    const { hasRoleAction } = useRoleActionFilter(settingRoleActions);
    const canCreate = hasRoleAction(SettingRole.EAction.GlobalRelationshipCreate);
    const canUpdate = hasRoleAction(SettingRole.EAction.GlobalRelationshipUpdate);
    const canDelete = hasRoleAction(SettingRole.EAction.GlobalRelationshipDelete);

    const [items, setItems] = useState<IGlobalRelationshipItem[]>([]);
    const [loading, setLoading] = useState(true);
    const [saving, setSaving] = useState(false);
    const [deleting, setDeleting] = useState(false);
    const [draft, setDraft] = useState<IRelationshipDraft>(blankDraft);
    const [language, setLanguage] = useState("ko");
    const [newLanguage, setNewLanguage] = useState("");
    const [dirty, setDirty] = useState(false);

    useEffect(() => {
        setPageAliasRef.current(t("settings.Global relationships"));
    }, [setPageAliasRef, t]);

    const loadAll = async () => {
        setLoading(true);
        try {
            const res = await api.get<{ global_relationships: IGlobalRelationshipItem[] }>("/settings/global-relationships");
            const list = res.data.global_relationships ?? [];
            setItems(list);
            if (list.length > 0 && !draft.uid) {
                const first = list[0];
                setDraft({
                    uid: first.uid,
                    parent_name: first.parent_name,
                    child_name: first.child_name,
                    description: first.description ?? "",
                    machine_semantic: first.machine_semantic,
                    is_system_default: first.is_system_default,
                    translations: {
                        ...blankDraft().translations,
                        ...(first.translations ?? {}),
                    },
                });
            }
        } catch {
            Toast.Add.error(t("errors.Internal server error"));
        } finally {
            setLoading(false);
        }
    };

    useEffect(() => {
        void loadAll();
    }, []);

    const builtinItems = useMemo(() => items.filter((item) => item.is_system_default || item.machine_semantic), [items]);
    const customItems = useMemo(() => items.filter((item) => !item.is_system_default && !item.machine_semantic), [items]);

    const selectItem = (item?: IGlobalRelationshipItem) => {
        if (dirty && !window.confirm(t("settings.Discard unsaved changes?"))) return;
        if (!item) {
            setDraft(blankDraft());
            setLanguage("ko");
            setDirty(false);
            return;
        }
        setDraft({
            uid: item.uid,
            parent_name: item.parent_name,
            child_name: item.child_name,
            description: item.description ?? "",
            machine_semantic: item.machine_semantic,
            is_system_default: item.is_system_default,
            translations: {
                ...blankDraft().translations,
                ...(item.translations ?? {}),
            },
        });
        setLanguage("ko");
        setDirty(false);
    };

    const currentLangText =
        language === "en"
            ? {
                  parent_name: draft.translations.en?.parent_name || draft.parent_name,
                  child_name: draft.translations.en?.child_name || draft.child_name,
                  description: draft.translations.en?.description || draft.description,
              }
            : (draft.translations[language] ?? { parent_name: "", child_name: "", description: "" });

    const editField = (field: "parent_name" | "child_name" | "description", value: string) => {
        setDraft((prev) => {
            const nextTranslations = {
                ...prev.translations,
                [language]: { ...(prev.translations[language] ?? {}), [field]: value },
            };
            const isPrimary = language === "ko" || (!prev[field] && language === "en");
            return {
                ...prev,
                ...(isPrimary || language === "en" ? { [field]: value } : {}),
                translations: nextTranslations,
            };
        });
        setDirty(true);
    };

    const canSave = draft.uid ? canUpdate : canCreate;
    const isLockedBuiltin = Boolean(draft.is_system_default || draft.machine_semantic);

    const submit = async () => {
        if (!canSave || saving) return;
        const primaryParent = (draft.parent_name || draft.translations.ko?.parent_name || draft.translations.en?.parent_name || "").trim();
        const primaryChild = (draft.child_name || draft.translations.ko?.child_name || draft.translations.en?.child_name || "").trim();
        const primaryDesc = (draft.description || draft.translations.ko?.description || draft.translations.en?.description || "").trim();
        if (!primaryParent || !primaryChild) return;
        setSaving(true);
        try {
            if (draft.uid) {
                await api.put(`/settings/global-relationship/${draft.uid}`, {
                    parent_name: primaryParent,
                    child_name: primaryChild,
                    description: primaryDesc,
                    translations: draft.translations,
                });
            } else {
                const res = await api.post<{ global_relationship: IGlobalRelationshipItem }>("/settings/global-relationship", {
                    parent_name: primaryParent,
                    child_name: primaryChild,
                    description: primaryDesc,
                    translations: draft.translations,
                });
                setDraft((prev) => ({ ...prev, uid: res.data.global_relationship.uid }));
            }
            setDirty(false);
            Toast.Add.success(t("common.Saved", { defaultValue: "저장되었습니다." }));
            await loadAll();
        } catch {
            Toast.Add.error(t("errors.Internal server error"));
        } finally {
            setSaving(false);
        }
    };

    const handleDelete = async () => {
        if (!draft.uid || isLockedBuiltin || !canDelete || deleting) return;
        if (!window.confirm(t("settings.interfaceText.Delete named relationship", { parent: draft.parent_name, child: draft.child_name }))) return;
        setDeleting(true);
        try {
            await api.delete(`/settings/global-relationship/${draft.uid}`);
            setItems((prev) => prev.filter((item) => item.uid !== draft.uid));
            setDraft(blankDraft());
            setDirty(false);
            Toast.Add.success(t("common.Deleted", { defaultValue: "삭제되었습니다." }));
        } catch {
            Toast.Add.error(t("errors.Internal server error"));
        } finally {
            setDeleting(false);
        }
    };

    const renderListCard = (item: IGlobalRelationshipItem, builtin: boolean) => {
        const display = localizedRel(item, i18n.language);
        const active = draft.uid === item.uid;
        return (
            <button
                key={item.uid}
                type="button"
                onClick={() => selectItem(item)}
                className={cn(
                    "flex w-full flex-col gap-1.5 rounded-xl border p-3 text-left transition-colors",
                    active ? "border-primary bg-primary/10" : "border-border/70 bg-card/70 hover:border-primary/40 hover:bg-card"
                )}
            >
                <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 items-center gap-1.5 text-sm font-semibold text-foreground">
                        <span className="truncate">{display.parent_name}</span>
                        <IconComponent icon="arrow-right" size="3.5" className="shrink-0 text-primary" />
                        <span className="truncate">{display.child_name}</span>
                    </div>
                    {builtin && (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-md border border-primary/30 bg-primary/10 px-1.5 py-0.5 text-[10px] font-medium text-primary">
                            <IconComponent icon="lock" size="3" />
                            {item.machine_semantic ? (SEMANTIC_LABEL[item.machine_semantic] ?? item.machine_semantic) : t("settings.interfaceText.Builtin")}
                        </span>
                    )}
                </div>
                {display.description && <p className="line-clamp-2 text-xs text-muted-foreground">{display.description}</p>}
            </button>
        );
    };

    const availableLanguages = Array.from(new Set([...Object.keys(LANGUAGES), ...Object.keys(draft.translations)]));

    return (
        <section className="mx-auto w-full max-w-5xl space-y-5 p-4 md:p-6">
            <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border/60 pb-4">
                <div>
                    <h1 className="text-xl font-semibold tracking-tight">{t("settings.Global relationships")}</h1>
                    <p className="mt-1 text-xs text-muted-foreground">
                        {t("settings.interfaceText.Relationship help")}
                    </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                    {canCreate && <GlobalRelationshipImport />}
                    <GlobalRelationshipExport />
                    {canCreate && (
                        <Button type="button" size="sm" onClick={() => selectItem(undefined)}>
                            <IconComponent icon="plus" size="4" className="mr-1" />
                            {t("settings.Add new")}
                        </Button>
                    )}
                </div>
            </header>

            <div className="grid gap-5 lg:grid-cols-[minmax(260px,340px)_1fr]">
                <div className="space-y-4">
                    {loading && <p className="text-xs text-muted-foreground">{t("common.Loading...")}</p>}
                    {!loading && builtinItems.length > 0 && (
                        <div className="space-y-2">
                            <h2 className="flex items-center gap-1.5 px-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                                <IconComponent icon="shield-check" size="3.5" className="text-primary" />
                                <span>{t("settings.interfaceText.Builtin relationships", { total: builtinItems.length })}</span>
                            </h2>
                            <div className="space-y-2">{builtinItems.map((item) => renderListCard(item, true))}</div>
                        </div>
                    )}
                    {!loading && (
                        <div className="space-y-2">
                            <h2 className="px-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                                {t("settings.interfaceText.Custom relationships", { total: customItems.length })}
                            </h2>
                            {customItems.length === 0 ? (
                                <p className="rounded-xl border border-dashed border-border/70 p-4 text-center text-xs text-muted-foreground">
                                    {t("settings.interfaceText.No custom relationships yet")}
                                </p>
                            ) : (
                                <div className="space-y-2">{customItems.map((item) => renderListCard(item, false))}</div>
                            )}
                        </div>
                    )}
                </div>

                <form
                    className="space-y-4 rounded-2xl border border-border/70 bg-card/70 p-5 shadow-sm"
                    onSubmit={(e) => {
                        e.preventDefault();
                        void submit();
                    }}
                >
                    <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/60 pb-3">
                        <div className="flex items-center gap-2 text-sm font-semibold">
                            <span className="rounded-md border border-border bg-muted/70 px-2 py-0.5">
                                {currentLangText.parent_name || t("settings.interfaceText.Parent name")}
                            </span>
                            <IconComponent icon="arrow-right" size="4" className="text-primary" />
                            <span className="rounded-md border border-border bg-muted/70 px-2 py-0.5">
                                {currentLangText.child_name || t("settings.interfaceText.Child name")}
                            </span>
                        </div>
                        {isLockedBuiltin && (
                            <span className="inline-flex items-center gap-1 rounded-md border border-primary/30 bg-primary/10 px-2 py-0.5 text-xs text-primary">
                                <IconComponent icon="lock" size="3" />
                                {t("settings.interfaceText.Builtin")}
                            </span>
                        )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5" role="tablist">
                        {availableLanguages.map((code) => (
                            <button
                                key={code}
                                type="button"
                                role="tab"
                                aria-selected={language === code}
                                onClick={() => setLanguage(code)}
                                className={cn(
                                    "rounded-md border px-2.5 py-1 text-xs font-medium transition-colors",
                                    language === code
                                        ? "border-primary bg-primary/15 text-primary"
                                        : "border-border/70 bg-background/60 text-muted-foreground hover:text-foreground"
                                )}
                            >
                                {LANGUAGES[code] ?? code}
                            </button>
                        ))}
                    </div>

                    <div className="grid gap-3 sm:grid-cols-2">
                        <label className="block space-y-1 text-sm">
                            <span className="text-muted-foreground">{t("settings.Parent name", { defaultValue: "상위 이름" })}</span>
                            <Input
                                value={currentLangText.parent_name ?? ""}
                                maxLength={100}
                                disabled={!canSave}
                                placeholder={t("settings.interfaceText.Parent example")}
                                onChange={(e) => editField("parent_name", e.target.value)}
                            />
                        </label>
                        <label className="block space-y-1 text-sm">
                            <span className="text-muted-foreground">{t("settings.Child name", { defaultValue: "하위 이름" })}</span>
                            <Input
                                value={currentLangText.child_name ?? ""}
                                maxLength={100}
                                disabled={!canSave}
                                placeholder={t("settings.interfaceText.Child example")}
                                onChange={(e) => editField("child_name", e.target.value)}
                            />
                        </label>
                    </div>

                    <label className="block space-y-1 text-sm">
                        <span className="text-muted-foreground">{t("common.Description", { defaultValue: "설명" })}</span>
                        <Textarea
                            value={currentLangText.description ?? ""}
                            maxLength={2000}
                            rows={3}
                            disabled={!canSave}
                            placeholder={t("settings.interfaceText.Describe this relationship")}
                            onChange={(e) => editField("description", e.target.value)}
                        />
                    </label>

                    {canSave && (
                        <div className="flex flex-wrap gap-2">
                            <Input
                                aria-label={t("settings.Language code")}
                                placeholder={t("settings.interfaceText.Language code examples")}
                                value={newLanguage}
                                onChange={(e) => setNewLanguage(e.target.value)}
                                className="max-w-44"
                            />
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                disabled={
                                    !/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8})*$/.test(newLanguage) ||
                                    !!draft.translations[newLanguage] ||
                                    Object.keys(draft.translations).length >= 30
                                }
                                onClick={() => {
                                    setDraft((prev) => ({
                                        ...prev,
                                        translations: {
                                            ...prev.translations,
                                            [newLanguage]: { parent_name: "", child_name: "", description: "" },
                                        },
                                    }));
                                    setLanguage(newLanguage);
                                    setNewLanguage("");
                                    setDirty(true);
                                }}
                            >
                                {t("settings.Add language")}
                            </Button>
                        </div>
                    )}

                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-4">
                        <div>
                            {draft.uid && isLockedBuiltin ? (
                                <span className="inline-flex items-center gap-1.5 rounded-md border border-border/70 bg-muted/60 px-2.5 py-1 text-xs text-muted-foreground">
                                    <IconComponent icon="lock" size="3.5" />
                                    <span>{t("settings.interfaceText.Protected relationship")}</span>
                                </span>
                            ) : draft.uid && canDelete ? (
                                <Button type="button" variant="destructive" size="sm" disabled={saving || deleting} onClick={() => void handleDelete()}>
                                    <IconComponent icon="trash-2" size="4" className="mr-1.5" />
                                    {t("common.Delete")}
                                </Button>
                            ) : null}
                        </div>
                        <Button type="submit" disabled={!canSave || saving || deleting || !dirty}>
                            {saving ? t("common.Saving...") : t("common.Save")}
                        </Button>
                    </div>
                </form>
            </div>
        </section>
    );
}
