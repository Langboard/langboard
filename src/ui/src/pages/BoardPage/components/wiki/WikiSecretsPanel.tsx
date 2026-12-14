import Button from "@/components/base/Button";
import Toast from "@/components/base/Toast";
import { api } from "@/core/helpers/Api";
import { cn } from "@/core/utils/ComponentUtils";
import { formatDateTime } from "@/core/utils/LocaleFormat";
import { secretReferenceHistoryHref } from "@/core/utils/SecretReferenceLink";
import SecretCopyForm from "@/pages/AccountPage/SecretCopyForm";
import {
    CheckIcon,
    CopyIcon,
    ExternalLinkIcon,
    EyeIcon,
    EyeOffIcon,
    HistoryIcon,
    KeyRoundIcon,
    LockIcon,
    PlusIcon,
    RefreshCwIcon,
    RotateCcwIcon,
    SearchIcon,
    ShieldCheckIcon,
    Trash2Icon,
} from "lucide-react";
import { useBoard } from "@/core/providers/BoardProvider";
import useAuthStore from "@/core/stores/AuthStore";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { Link } from "react-router";

export interface BoardSecretItem {
    name: string;
    revision: number;
    scope: string;
    scope_uid: string;
    state: "active" | "revoked";
    uri: string;
    creator_uid?: string;
    reveal_policy?: "board_editors" | "creator_only" | "selected_users";
    reveal_user_uids?: string[];
}

interface SecretHistoryItem {
    uid: string;
    created_at: string;
    actor_uid: string | null;
    actor_kind?: "user" | "workload";
    principal_id?: string | null;
    action: string;
    revision_before: number | null;
    revision_after: number;
    source_kind: string;
    source_link?: { kind: "card" | "wiki"; href: string };
    request_id?: string | null;
    reason_code?: string | null;
}

interface WikiSecretsPanelProps {
    projectUID: string;
    onCountChange?: (count: number) => void;
}

function extractReferenceUID(uri: string): string {
    return uri.replace(/^secret:\/\/ref\//, "");
}

export default function WikiSecretsPanel({ projectUID, onCountChange }: WikiSecretsPanelProps) {
    const [t, i18n] = useTranslation();
    const [items, setItems] = useState<BoardSecretItem[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState(false);
    const [search, setSearch] = useState("");
    const [selectedUri, setSelectedUri] = useState<string | null>(null);

    const [createOpen, setCreateOpen] = useState(false);
    const [createName, setCreateName] = useState("");
    const [createBusy, setCreateBusy] = useState(false);
    const [pendingInputUrl, setPendingInputUrl] = useState<{ url: string; label: string } | null>(null);

    const [history, setHistory] = useState<SecretHistoryItem[]>([]);
    const [historyLoading, setHistoryLoading] = useState(false);
    const [historyError, setHistoryError] = useState(false);

    const [copyOpen, setCopyOpen] = useState(false);
    const [rotateBusy, setRotateBusy] = useState(false);
    const [revokeConfirm, setRevokeConfirm] = useState(false);
    const [revokeBusy, setRevokeBusy] = useState(false);
    const [copiedKey, setCopiedKey] = useState<string | null>(null);
    const [revealedValue, setRevealedValue] = useState<string | null>(null);
    const [revealBusy, setRevealBusy] = useState(false);
    const [aclBusy, setAclBusy] = useState(false);
    const { project } = useBoard();
    const currentUser = useAuthStore((s) => s.currentUser);

    const loadSecrets = useCallback(async () => {
        setLoading(true);
        setError(false);
        try {
            const { data } = await api.get(`/board/${projectUID}/secrets`, { params: { limit: 50 } });
            const list: BoardSecretItem[] = Array.isArray(data?.items) ? data.items : [];
            setItems(list);
            onCountChange?.(list.length);
            setSelectedUri((prev) => {
                if (prev && list.some((item) => item.uri === prev)) {
                    return prev;
                }
                return list[0]?.uri ?? null;
            });
        } catch {
            setError(true);
        } finally {
            setLoading(false);
        }
    }, [projectUID, onCountChange]);

    useEffect(() => {
        void loadSecrets();
    }, [loadSecrets]);

    const filteredItems = useMemo(() => {
        const q = search.trim().toLowerCase();
        if (!q) return items;
        return items.filter(
            (item) => item.name.toLowerCase().includes(q) || item.uri.toLowerCase().includes(q)
        );
    }, [items, search]);

    const selected = useMemo(
        () => items.find((item) => item.uri === selectedUri) ?? null,
        [items, selectedUri]
    );
    const selectedUID = selected ? extractReferenceUID(selected.uri) : null;

    const loadHistory = useCallback(async (referenceUID: string) => {
        setHistoryLoading(true);
        setHistoryError(false);
        try {
            const { data } = await api.get(`/secret-references/${referenceUID}/history`, { params: { limit: 20 } });
            setHistory(Array.isArray(data?.items) ? data.items : []);
        } catch {
            setHistory([]);
            setHistoryError(true);
        } finally {
            setHistoryLoading(false);
        }
    }, []);

    useEffect(() => {
        setCopyOpen(false);
        setRevokeConfirm(false);
        setRevealedValue(null);
        if (!selectedUID) {
            setHistory([]);
            return;
        }
        void loadHistory(selectedUID);
    }, [selectedUID, loadHistory]);

    useEffect(() => {
        if (revealedValue === null) return;
        const timer = window.setTimeout(() => setRevealedValue(null), 30000);
        return () => window.clearTimeout(timer);
    }, [revealedValue]);

    const handleUpdateRevealAccess = async (
        policy: "board_editors" | "creator_only" | "selected_users",
        userUids: string[]
    ) => {
        if (!selected || !selectedUID || aclBusy) return;
        setAclBusy(true);
        try {
            const { data } = await api.patch(`/board/${projectUID}/secrets/${selectedUID}/access`, {
                reveal_policy: policy,
                reveal_user_uids: policy === "selected_users" ? userUids : [],
            });
            const updated: BoardSecretItem | undefined = data?.reference;
            if (updated) {
                setItems((prev) => prev.map((item) => (item.uri === updated.uri ? { ...item, ...updated } : item)));
            }
            Toast.Add.success(t("wiki.secrets.aclUpdated", { defaultValue: "열람 권한이 저장되었습니다." }));
        } catch {
            Toast.Add.error(t("wiki.secrets.aclFailed", { defaultValue: "열람 권한 변경은 등록자 또는 관리자만 가능합니다." }));
        } finally {
            setAclBusy(false);
        }
    };

    const handleReveal = async (copyImmediately = false) => {
        if (!selected || !selectedUID || revealBusy) return;
        setRevealBusy(true);
        try {
            const { data } = await api.post(`/board/${projectUID}/secrets/${selectedUID}/reveal`);
            const value = typeof data?.value === "string" ? data.value : null;
            if (!value) throw new Error("Empty secret value");
            if (copyImmediately) {
                await navigator.clipboard.writeText(value);
                setCopiedKey("plaintext");
                Toast.Add.success(
                    t("wiki.secrets.plaintextCopied", { defaultValue: "평문 값이 클립보드에 복사되었습니다 (감사 이력 기록됨)." })
                );
                window.setTimeout(() => setCopiedKey((c) => (c === "plaintext" ? null : c)), 1800);
            } else {
                setRevealedValue(value);
            }
            void loadHistory(selectedUID);
        } catch {
            Toast.Add.error(
                t("wiki.secrets.revealFailed", { defaultValue: "시크릿 값을 열람할 권한이 없거나 불러오지 못했습니다." })
            );
        } finally {
            setRevealBusy(false);
        }
    };

    const handleCopyText = useCallback(
        async (key: string, value: string) => {
            try {
                await navigator.clipboard.writeText(value);
                setCopiedKey(key);
                Toast.Add.success(t("wiki.secrets.copied", { defaultValue: "복사되었습니다." }));
                window.setTimeout(() => {
                    setCopiedKey((current) => (current === key ? null : current));
                }, 1800);
            } catch {
                Toast.Add.error(t("wiki.secrets.copyFailed", { defaultValue: "클립보드 복사에 실패했습니다." }));
            }
        },
        [t]
    );

    const handleCreateSubmit = async (e: React.FormEvent) => {
        e.preventDefault();
        const trimmed = createName.trim();
        if (!trimmed || createBusy) return;
        setCreateBusy(true);
        try {
            const { data } = await api.post(`/board/${projectUID}/secrets/input`, { name: trimmed });
            const inputUrl = data?.input_url as string | undefined;
            if (!inputUrl) throw new Error("Missing input_url");
            setPendingInputUrl({ url: inputUrl, label: trimmed });
            setCreateName("");
            setCreateOpen(false);
            window.open(inputUrl, "_blank", "noopener,noreferrer");
            Toast.Add.success(
                t("wiki.secrets.inputOpened", {
                    defaultValue: "새 탭에서 안전한 시크릿 입력 창을 열었습니다. 저장 후 새로고침하세요.",
                })
            );
        } catch {
            Toast.Add.error(
                t("wiki.secrets.createFailed", {
                    defaultValue: "시크릿 입력 세션을 시작하지 못했습니다. 이름 형식(영소문자/숫자/-/_/슬래시)을 확인하세요.",
                })
            );
        } finally {
            setCreateBusy(false);
        }
    };

    const handleRotate = async () => {
        if (!selected || !selectedUID || rotateBusy) return;
        setRotateBusy(true);
        try {
            const { data } = await api.post(`/board/${projectUID}/secrets/${selectedUID}/rotate-input`, {
                expected_revision: selected.revision,
            });
            const inputUrl = data?.input_url as string | undefined;
            if (!inputUrl) throw new Error("Missing input_url");
            setPendingInputUrl({ url: inputUrl, label: `${selected.name} (v${selected.revision} → v${selected.revision + 1})` });
            window.open(inputUrl, "_blank", "noopener,noreferrer");
            Toast.Add.success(
                t("wiki.secrets.rotateOpened", {
                    defaultValue: "새 탭에서 시크릿 값 교체 창을 열었습니다. 저장 후 새로고침하세요.",
                })
            );
        } catch {
            Toast.Add.error(
                t("wiki.secrets.rotateFailed", { defaultValue: "시크릿 교체 세션을 시작하지 못했습니다." })
            );
        } finally {
            setRotateBusy(false);
        }
    };

    const handleRevoke = async () => {
        if (!selected || !selectedUID || revokeBusy) return;
        setRevokeBusy(true);
        try {
            await api.post(`/board/${projectUID}/secrets/${selectedUID}/revoke`, {
                expected_revision: selected.revision,
            });
            setRevokeConfirm(false);
            Toast.Add.success(t("wiki.secrets.revoked", { defaultValue: "시크릿이 폐기되었습니다." }));
            await loadSecrets();
        } catch {
            Toast.Add.error(t("wiki.secrets.revokeFailed", { defaultValue: "시크릿 폐기에 실패했습니다." }));
        } finally {
            setRevokeBusy(false);
        }
    };

    return (
        <div
            data-testid="wiki-secrets-panel"
            className="flex flex-col gap-4"
        >
            {pendingInputUrl && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary/30 bg-primary/5 px-4 py-3 text-sm">
                    <div className="flex items-center gap-2.5">
                        <ShieldCheckIcon className="h-4 w-4 shrink-0 text-primary" />
                        <span>
                            {t("wiki.secrets.pendingBanner", {
                                defaultValue: "일회용 안전 입력 창이 준비되었습니다:",
                            })}{" "}
                            <strong className="font-mono text-xs">{pendingInputUrl.label}</strong>
                        </span>
                    </div>
                    <div className="flex items-center gap-2">
                        <a
                            href={pendingInputUrl.url}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 rounded-md border bg-background px-2.5 py-1 text-xs font-medium text-primary hover:bg-accent"
                        >
                            {t("wiki.secrets.openInputPage", { defaultValue: "입력 페이지 열기" })}
                            <ExternalLinkIcon className="h-3 w-3" />
                        </a>
                        <Button
                            size="sm"
                            variant="default"
                            onClick={() => {
                                setPendingInputUrl(null);
                                void loadSecrets();
                            }}
                        >
                            <RefreshCwIcon className="mr-1 h-3.5 w-3.5" />
                            {t("common.Refresh", { defaultValue: "새로고침" })}
                        </Button>
                    </div>
                </div>
            )}

            <div className="grid min-h-[calc(100vh_-_theme(spacing.56))] grid-cols-1 gap-4 lg:grid-cols-12">
                {/* Left Sidebar: Secret List */}
                <section className="flex flex-col overflow-hidden rounded-xl border bg-card/70 shadow-sm lg:col-span-4">
                    <div className="flex items-center justify-between gap-2 border-b px-4 py-3">
                        <div className="flex items-center gap-2">
                            <KeyRoundIcon className="h-4 w-4 text-primary" />
                            <h2 className="text-sm font-semibold">
                                {t("wiki.secrets.listTitle", { defaultValue: "프로젝트 시크릿" })}
                            </h2>
                            <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                                {items.length}
                            </span>
                        </div>
                        <div className="flex items-center gap-1">
                            <Button
                                size="icon-sm"
                                variant="ghost"
                                title={t("common.Refresh", { defaultValue: "새로고침" })}
                                onClick={() => void loadSecrets()}
                                disabled={loading}
                            >
                                <RefreshCwIcon className={cn("h-3.5 w-3.5", loading && "animate-spin")} />
                            </Button>
                            <Button
                                size="sm"
                                variant="default"
                                className="h-7 gap-1 px-2.5 text-xs"
                                onClick={() => setCreateOpen((v) => !v)}
                            >
                                <PlusIcon className="h-3.5 w-3.5" />
                                {t("wiki.secrets.newSecret", { defaultValue: "새 시크릿" })}
                            </Button>
                        </div>
                    </div>

                    {createOpen && (
                        <form onSubmit={handleCreateSubmit} className="flex flex-col gap-2 border-b bg-muted/30 p-3">
                            <label className="text-xs font-medium text-muted-foreground">
                                {t("wiki.secrets.nameLabel", { defaultValue: "시크릿 이름 (예: prod/api-key)" })}
                            </label>
                            <div className="flex gap-1.5">
                                <input
                                    type="text"
                                    autoFocus
                                    value={createName}
                                    onChange={(e) => setCreateName(e.target.value)}
                                    pattern="[a-z0-9_\-]+(/[a-z0-9_\-]+){0,7}"
                                    maxLength={256}
                                    placeholder={t("settings.interfaceText.Secret name example")}
                                    className="h-8 flex-1 rounded-md border bg-background px-2.5 font-mono text-xs outline-none focus:border-primary"
                                    required
                                />
                                <Button type="submit" size="sm" disabled={createBusy || !createName.trim()} className="h-8 px-3 text-xs">
                                    {t("wiki.secrets.openInput", { defaultValue: "입력창 열기" })}
                                </Button>
                            </div>
                            <p className="text-[11px] text-muted-foreground">
                                {t("wiki.secrets.nameRuleHint", {
                                    defaultValue: "이름 규칙: 영문 소문자(a-z), 숫자(0-9), -, _, / 만 허용 (대문자·공백 불가). 실제 값은 일회용 보안 페이지에서 입력됩니다.",
                                })}
                            </p>
                            {createName.trim() && !/^[a-z0-9_-]+(?:\/[a-z0-9_-]+){0,7}$/.test(createName.trim()) && (
                                <p className="text-[11px] font-medium text-destructive">
                                    {t("wiki.secrets.nameInvalidInline", {
                                        defaultValue: "영문 소문자, 숫자, -, _, / 만 사용할 수 있습니다 (예: prod/api-key).",
                                    })}
                                </p>
                            )}
                        </form>
                    )}

                    <div className="border-b p-2.5">
                        <div className="relative">
                            <SearchIcon className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
                            <input
                                type="search"
                                value={search}
                                onChange={(e) => setSearch(e.target.value)}
                                placeholder={t("wiki.secrets.searchPlaceholder", { defaultValue: "시크릿 이름 또는 URI 검색..." })}
                                className="h-8 w-full rounded-lg border bg-background pl-8 pr-3 text-xs outline-none focus:border-primary"
                            />
                        </div>
                    </div>

                    <div className="flex-1 overflow-y-auto p-2">
                        {loading ? (
                            <div className="space-y-2 p-2">
                                {[0, 1, 2].map((idx) => (
                                    <div key={idx} className="h-14 animate-pulse rounded-lg bg-muted/60" />
                                ))}
                            </div>
                        ) : error ? (
                            <div className="flex flex-col items-center justify-center gap-2 py-10 text-center text-xs text-muted-foreground">
                                <p>{t("wiki.secrets.loadFailed", { defaultValue: "시크릿 목록을 불러오지 못했습니다." })}</p>
                                <Button size="sm" variant="secondary" onClick={() => void loadSecrets()}>
                                    {t("common.Retry", { defaultValue: "다시 시도" })}
                                </Button>
                            </div>
                        ) : filteredItems.length === 0 ? (
                            <div className="flex flex-col items-center justify-center gap-2 px-4 py-12 text-center">
                                <div className="flex h-10 w-10 items-center justify-center rounded-full bg-muted text-muted-foreground">
                                    <LockIcon className="h-5 w-5" />
                                </div>
                                <p className="text-sm font-medium">
                                    {items.length === 0
                                        ? t("wiki.secrets.emptyTitle", { defaultValue: "등록된 시크릿이 없습니다" })
                                        : t("wiki.secrets.noMatch", { defaultValue: "검색 결과가 없습니다" })}
                                </p>
                                <p className="max-w-xs text-xs text-muted-foreground">
                                    {t("wiki.secrets.emptyHelp", {
                                        defaultValue: "위키 본문에서 텍스트를 드래그해 시크릿으로 변환하거나, 상단의 '새 시크릿' 버튼으로 등록하세요.",
                                    })}
                                </p>
                            </div>
                        ) : (
                            <ul className="space-y-1">
                                {filteredItems.map((item) => {
                                    const active = item.uri === selectedUri;
                                    return (
                                        <li key={item.uri}>
                                            <button
                                                type="button"
                                                onClick={() => setSelectedUri(item.uri)}
                                                className={cn(
                                                    "flex w-full items-start justify-between gap-2 rounded-lg border px-3 py-2.5 text-left transition-colors",
                                                    active
                                                        ? "border-primary/40 bg-primary/10 text-foreground"
                                                        : "border-transparent hover:bg-accent/60"
                                                )}
                                            >
                                                <div className="min-w-0 flex-1">
                                                    <div className="flex items-center gap-1.5">
                                                        <LockIcon className={cn("h-3.5 w-3.5 shrink-0", active ? "text-primary" : "text-muted-foreground")} />
                                                        <span className="truncate font-mono text-xs font-semibold">{item.name}</span>
                                                    </div>
                                                    <p className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
                                                        {item.uri}
                                                    </p>
                                                </div>
                                                <span className="shrink-0 rounded-md border bg-background px-1.5 py-0.5 font-mono text-[10px] font-medium text-muted-foreground">
                                                    {t("settings.interfaceText.Revision", { version: item.revision })}
                                                </span>
                                            </button>
                                        </li>
                                    );
                                })}
                            </ul>
                        )}
                    </div>
                </section>

                {/* Right Pane: Secret Viewer & Audit Timeline */}
                <section className="flex flex-col overflow-hidden rounded-xl border bg-card/70 shadow-sm lg:col-span-8">
                    {!selected || !selectedUID ? (
                        <div className="flex flex-1 flex-col items-center justify-center gap-3 p-10 text-center text-muted-foreground">
                            <ShieldCheckIcon className="h-10 w-10 opacity-40" />
                            <p className="text-sm font-medium text-foreground">
                                {t("wiki.secrets.selectPrompt", { defaultValue: "좌측에서 시크릿을 선택하세요" })}
                            </p>
                            <p className="max-w-md text-xs">
                                {t("wiki.secrets.selectHint", {
                                    defaultValue: "시크릿 참조 URI, 위키 마크다운 링크, 값 교체(Rotate), 복제 및 감사 이력을 한눈에 관리할 수 있습니다.",
                                })}
                            </p>
                        </div>
                    ) : (
                        <div className="flex flex-1 flex-col divide-y overflow-y-auto">
                            {/* Detail Header */}
                            <div className="flex flex-wrap items-start justify-between gap-3 p-5">
                                <div className="min-w-0 space-y-1">
                                    <div className="flex flex-wrap items-center gap-2">
                                        <span className="flex h-8 w-8 items-center justify-center rounded-lg bg-primary/10 text-primary">
                                            <LockIcon className="h-4 w-4" />
                                        </span>
                                        <h3 className="break-all font-mono text-lg font-semibold">{selected.name}</h3>
                                        <span className="rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                                            {t(`myAccount.secretHistory.states.${selected.state}`, { defaultValue: selected.state })}
                                        </span>
                                        <span className="rounded-full border bg-muted px-2 py-0.5 font-mono text-[11px] text-muted-foreground">
                                            {t("settings.interfaceText.Revision", { version: selected.revision })}
                                        </span>
                                    </div>
                                    <p className="text-xs text-muted-foreground">
                                        {t("wiki.secrets.zeroPlaintextNote", {
                                            defaultValue:
                                                "AI(MCP) 및 봇에는 평문이 절대 노출되지 않습니다. 편집 권한이 있는 팀원은 감사 이력을 남기고 값을 열람하거나 복사할 수 있습니다.",
                                        })}
                                    </p>
                                </div>
                                <div className="flex flex-wrap items-center gap-1.5">
                                    <Button
                                        size="sm"
                                        variant="default"
                                        disabled={revealBusy}
                                        onClick={() => (revealedValue !== null ? setRevealedValue(null) : void handleReveal(false))}
                                    >
                                        {revealedValue !== null ? (
                                            <EyeOffIcon className="mr-1.5 h-3.5 w-3.5" />
                                        ) : (
                                            <EyeIcon className="mr-1.5 h-3.5 w-3.5" />
                                        )}
                                        {revealedValue !== null
                                            ? t("wiki.secrets.hideValue", { defaultValue: "값 숨기기" })
                                            : t("wiki.secrets.revealValue", { defaultValue: "값 보기" })}
                                    </Button>
                                    <Button
                                        size="sm"
                                        variant="secondary"
                                        disabled={revealBusy}
                                        onClick={() => void handleReveal(true)}
                                    >
                                        {copiedKey === "plaintext" ? (
                                            <CheckIcon className="mr-1.5 h-3.5 w-3.5" />
                                        ) : (
                                            <CopyIcon className="mr-1.5 h-3.5 w-3.5" />
                                        )}
                                        {t("wiki.secrets.copyPlaintext", { defaultValue: "평문 복사" })}
                                    </Button>
                                    <Button size="sm" variant="secondary" disabled={rotateBusy} onClick={() => void handleRotate()}>
                                        <RotateCcwIcon className="mr-1.5 h-3.5 w-3.5" />
                                        {t("wiki.secrets.rotate", { defaultValue: "값 교체" })}
                                    </Button>
                                    <Button
                                        size="sm"
                                        variant="secondary"
                                        onClick={() => setCopyOpen((v) => !v)}
                                    >
                                        <CopyIcon className="mr-1.5 h-3.5 w-3.5" />
                                        {t("wiki.secrets.duplicate", { defaultValue: "참조 복제" })}
                                    </Button>
                                    {!revokeConfirm ? (
                                        <Button
                                            size="sm"
                                            variant="ghost"
                                            className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                                            onClick={() => setRevokeConfirm(true)}
                                        >
                                            <Trash2Icon className="mr-1.5 h-3.5 w-3.5" />
                                            {t("wiki.secrets.revoke", { defaultValue: "폐기" })}
                                        </Button>
                                    ) : (
                                        <div className="flex items-center gap-1 rounded-md border border-destructive/40 bg-destructive/10 px-2 py-1">
                                            <span className="text-xs font-medium text-destructive">
                                                {t("wiki.secrets.confirmRevoke", { defaultValue: "정말 폐기?" })}
                                            </span>
                                            <Button
                                                size="sm"
                                                variant="destructive"
                                                className="h-6 px-2 text-xs"
                                                disabled={revokeBusy}
                                                onClick={() => void handleRevoke()}
                                            >
                                                {t("common.Delete", { defaultValue: "확인" })}
                                            </Button>
                                            <Button
                                                size="sm"
                                                variant="ghost"
                                                className="h-6 px-2 text-xs"
                                                disabled={revokeBusy}
                                                onClick={() => setRevokeConfirm(false)}
                                            >
                                                {t("common.Cancel", { defaultValue: "취소" })}
                                            </Button>
                                        </div>
                                    )}
                                </div>
                            </div>

                            {/* Per-secret Reveal ACL */}
                            <div className="space-y-2 px-5 py-3">
                                <div className="flex flex-wrap items-center justify-between gap-2">
                                    <span className="text-xs font-medium text-muted-foreground">
                                        {t("wiki.secrets.revealAcl", { defaultValue: "값 보기 · 평문 복사 권한" })}
                                    </span>
                                    {(currentUser?.is_admin || (selected.creator_uid && currentUser?.uid === selected.creator_uid)) ? (
                                        <div className="flex flex-wrap items-center gap-1">
                                            {(
                                                [
                                                    ["board_editors", "보드 편집자 전체"],
                                                    ["creator_only", "등록자만"],
                                                    ["selected_users", "지정 멤버"],
                                                ] as const
                                            ).map(([policyKey, label]) => (
                                                <Button
                                                    key={policyKey}
                                                    type="button"
                                                    size="sm"
                                                    variant={(selected.reveal_policy ?? "board_editors") === policyKey ? "default" : "outline"}
                                                    className="h-6 px-2 text-[11px]"
                                                    disabled={aclBusy}
                                                    onClick={() =>
                                                        void handleUpdateRevealAccess(policyKey, selected.reveal_user_uids ?? [])
                                                    }
                                                >
                                                    {label}
                                                </Button>
                                            ))}
                                        </div>
                                    ) : (
                                        <span className="rounded-full border bg-muted px-2 py-0.5 text-[11px] text-muted-foreground">
                                            {(selected.reveal_policy ?? "board_editors") === "creator_only"
                                                ? t("settings.interfaceText.Creator only")
                                                : (selected.reveal_policy ?? "board_editors") === "selected_users"
                                                  ? t("settings.interfaceText.Selected members", { total: (selected.reveal_user_uids ?? []).length })
                                                  : t("settings.interfaceText.All board editors")}
                                        </span>
                                    )}
                                </div>
                                {(selected.reveal_policy ?? "board_editors") === "selected_users" &&
                                    (currentUser?.is_admin || (selected.creator_uid && currentUser?.uid === selected.creator_uid)) && (
                                        <div className="flex flex-wrap gap-1.5 pt-1">
                                            {(project.all_members ?? []).map((member) => {
                                                const active = (selected.reveal_user_uids ?? []).includes(member.uid);
                                                const memberName =
                                                    `${member.firstname ?? ""} ${member.lastname ?? ""}`.trim() || member.username;
                                                return (
                                                    <Button
                                                        key={member.uid}
                                                        type="button"
                                                        size="sm"
                                                        variant={active ? "secondary" : "outline"}
                                                        className="h-6 gap-1 px-2 text-[11px]"
                                                        disabled={aclBusy}
                                                        onClick={() => {
                                                            const current = selected.reveal_user_uids ?? [];
                                                            const next = active
                                                                ? current.filter((u) => u !== member.uid)
                                                                : [...current, member.uid];
                                                            void handleUpdateRevealAccess("selected_users", next);
                                                        }}
                                                    >
                                                        {active && <CheckIcon className="h-3 w-3" />}
                                                        {memberName}
                                                    </Button>
                                                );
                                            })}
                                        </div>
                                    )}
                            </div>

                            {revealedValue !== null && (
                                <div className="flex flex-wrap items-center justify-between gap-2 bg-amber-500/10 px-5 py-3">
                                    <div className="min-w-0 flex-1 space-y-0.5">
                                        <span className="text-[11px] font-medium text-amber-700 dark:text-amber-300">
                                            {t("wiki.secrets.revealedBanner", {
                                                defaultValue: "열람된 시크릿 값 (30초 후 자동 숨김 · 감사 이력 기록됨)",
                                            })}
                                        </span>
                                        <code className="block break-all rounded bg-background px-2.5 py-1.5 font-mono text-xs text-foreground">
                                            {revealedValue}
                                        </code>
                                    </div>
                                    <Button
                                        size="sm"
                                        variant="secondary"
                                        onClick={() => void handleCopyText("revealed", revealedValue)}
                                    >
                                        {copiedKey === "revealed" ? (
                                            <CheckIcon className="mr-1 h-3.5 w-3.5" />
                                        ) : (
                                            <CopyIcon className="mr-1 h-3.5 w-3.5" />
                                        )}
                                        {t("common.Copy", { defaultValue: "복사" })}
                                    </Button>
                                </div>
                            )}

                            {/* Canonical URI & Wiki Markdown Snippets */}
                            <div className="grid grid-cols-1 gap-3 bg-muted/20 p-5 md:grid-cols-2">
                                <div className="rounded-lg border bg-background p-3">
                                    <div className="mb-1.5 flex items-center justify-between">
                                        <span className="text-[11px] font-medium text-muted-foreground">
                                            {t("wiki.secrets.canonicalUri", { defaultValue: "시크릿 참조 URI (MCP / AI 바인딩용)" })}
                                        </span>
                                        <button
                                            type="button"
                                            onClick={() => void handleCopyText("uri", selected.uri)}
                                            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-primary hover:bg-accent"
                                        >
                                            {copiedKey === "uri" ? <CheckIcon className="h-3 w-3" /> : <CopyIcon className="h-3 w-3" />}
                                            {t("common.Copy", { defaultValue: "복사" })}
                                        </button>
                                    </div>
                                    <code className="block truncate rounded bg-muted/60 px-2 py-1.5 font-mono text-xs">
                                        {selected.uri}
                                    </code>
                                </div>
                                <div className="rounded-lg border bg-background p-3">
                                    <div className="mb-1.5 flex items-center justify-between">
                                        <span className="text-[11px] font-medium text-muted-foreground">
                                            {t("wiki.secrets.wikiMarkdown", { defaultValue: "위키 마크다운 참조" })}
                                        </span>
                                        <button
                                            type="button"
                                            onClick={() => void handleCopyText("md", `[${selected.name}](${selected.uri})`)}
                                            className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] font-medium text-primary hover:bg-accent"
                                        >
                                            {copiedKey === "md" ? <CheckIcon className="h-3 w-3" /> : <CopyIcon className="h-3 w-3" />}
                                            {t("common.Copy", { defaultValue: "복사" })}
                                        </button>
                                    </div>
                                    <code className="block truncate rounded bg-muted/60 px-2 py-1.5 font-mono text-xs">
                                        [{selected.name}]({selected.uri})
                                    </code>
                                </div>
                            </div>

                            {copyOpen && (
                                <div className="p-5">
                                    <SecretCopyForm
                                        key={selectedUID}
                                        referenceUID={selectedUID}
                                        onClose={() => setCopyOpen(false)}
                                        onCopied={() => {
                                            void loadSecrets();
                                            void loadHistory(selectedUID);
                                        }}
                                    />
                                </div>
                            )}

                            {/* Audit History Timeline */}
                            <div className="flex flex-1 flex-col gap-3 p-5">
                                <div className="flex items-center justify-between">
                                    <div className="flex items-center gap-2">
                                        <HistoryIcon className="h-4 w-4 text-muted-foreground" />
                                        <h4 className="text-sm font-semibold">
                                            {t("myAccount.secretHistory.title", { defaultValue: "시크릿 변경 및 사용 이력" })}
                                        </h4>
                                    </div>
                                    {secretReferenceHistoryHref(selected.uri) && (
                                        <Link
                                            to={secretReferenceHistoryHref(selected.uri)!}
                                            className="inline-flex items-center gap-1 text-xs text-primary hover:underline"
                                        >
                                            {t("wiki.secrets.openFullHistory", { defaultValue: "전체 이력 보기" })}
                                            <ExternalLinkIcon className="h-3 w-3" />
                                        </Link>
                                    )}
                                </div>

                                {historyLoading ? (
                                    <div className="space-y-2">
                                        {[0, 1].map((idx) => (
                                            <div key={idx} className="h-12 animate-pulse rounded-lg bg-muted/50" />
                                        ))}
                                    </div>
                                ) : historyError ? (
                                    <p className="text-xs text-muted-foreground">
                                        {t("myAccount.secretHistory.failed", { defaultValue: "이력을 불러오지 못했습니다." })}
                                    </p>
                                ) : history.length === 0 ? (
                                    <p className="text-xs text-muted-foreground">
                                        {t("myAccount.secretHistory.empty", { defaultValue: "기록된 이력이 없습니다." })}
                                    </p>
                                ) : (
                                    <ol className="divide-y rounded-lg border bg-background">
                                        {history.map((item) => (
                                            <li key={item.uid} className="flex flex-col gap-1 px-4 py-3 text-xs">
                                                <div className="flex flex-wrap items-center justify-between gap-2">
                                                    <span className="font-semibold text-foreground">
                                                        {t(`myAccount.secretHistory.actions.${item.action}`, { defaultValue: item.action })}
                                                    </span>
                                                    <time className="text-[11px] text-muted-foreground" dateTime={item.created_at}>
                                                        {formatDateTime(new Date(item.created_at), i18n.language)}
                                                    </time>
                                                </div>
                                                <div className="flex flex-wrap items-center gap-2 text-[11px] text-muted-foreground">
                                                    <span>
                                                        {item.actor_kind === "workload"
                                                            ? t("myAccount.secretHistory.keywordWorkload", { defaultValue: "Workload" })
                                                            : `${t("myAccount.secretHistory.actor", { defaultValue: "Actor" })} ${item.actor_uid ?? ""}`}
                                                    </span>
                                                    <span>·</span>
                                                    <span>{item.source_kind}</span>
                                                    <span>·</span>
                                                    <span className="font-mono">
                                                        {item.revision_before === null
                                                            ? t("settings.interfaceText.Revision", { version: item.revision_after })
                                                            : t("settings.interfaceText.Revision change", { before: item.revision_before, after: item.revision_after })}
                                                    </span>
                                                    {item.source_link?.href && (
                                                        <>
                                                            <span>·</span>
                                                            <Link className="text-primary hover:underline" to={item.source_link.href}>
                                                                {t(
                                                                    item.source_link.kind === "wiki"
                                                                        ? "myAccount.secretHistory.openSourceWiki"
                                                                        : "myAccount.secretHistory.openSource",
                                                                    { defaultValue: "원본 열기" }
                                                                )}
                                                            </Link>
                                                        </>
                                                    )}
                                                </div>
                                            </li>
                                        ))}
                                    </ol>
                                )}
                            </div>
                        </div>
                    )}
                </section>
            </div>
        </div>
    );
}
