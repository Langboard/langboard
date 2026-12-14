import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { api } from "@/core/helpers/Api";
import { ROUTES } from "@/core/routing/constants";
import { usePageNavigateRef } from "@/core/hooks/usePageNavigate";
import { usePageHeader } from "@/core/providers/PageHeaderProvider";
import Button from "@/components/base/Button";
import IconComponent from "@/components/base/IconComponent";
import { cn } from "@/core/utils/ComponentUtils";

interface PersonalSignal {
    signal_uid: string;
    project_uid: string;
    project_title: string;
    resource_name: string;
    provider: string;
    provider_name?: string;
    external_id: string;
    commit_sha: string;
}

const uid = /^[A-Za-z0-9]{1,11}$/;

const providerTone = (provider: string) => {
    const key = provider.toLowerCase();
    if (key.includes("github")) return "border-sky-500/30 bg-sky-500/10 text-sky-300";
    if (key.includes("dokploy")) return "border-emerald-500/30 bg-emerald-500/10 text-emerald-300";
    if (key.includes("glitchtip") || key.includes("sentry")) return "border-amber-500/30 bg-amber-500/10 text-amber-300";
    return "border-primary/30 bg-primary/10 text-primary";
};

export default function PersonalSignalInbox({ actorScope }: { actorScope: string }) {
    const [t] = useTranslation();
    const navigate = usePageNavigateRef();
    const { setPageAliasRef } = usePageHeader();
    const [items, setItems] = useState<PersonalSignal[]>([]);
    const [cursor, setCursor] = useState<string | null>(null);
    const [pending, setPending] = useState(false);
    const [error, setError] = useState(false);
    const [selectedProvider, setSelectedProvider] = useState<string>("all");
    const controller = useRef<AbortController | null>(null);
    const generation = useRef(0);
    const text = (key: string) => t(`dashboard.personalInbox.${key}`);

    useEffect(() => {
        setPageAliasRef.current(text("title"));
    }, [setPageAliasRef, t]);

    const load = async (after?: string) => {
        controller.current?.abort();
        const request = new AbortController();
        controller.current = request;
        const current = ++generation.current;
        setPending(true);
        setError(false);
        // Fresh authority is checked on every page. Discard previous results while
        // loading so a revoked board cannot remain actionable during refresh.
        setItems([]);
        setCursor(null);
        try {
            const response = await api.get<{ items: PersonalSignal[]; next_cursor: string | null }>("/dashboard/signals/inbox", {
                signal: request.signal,
                params: after ? { after } : undefined,
            });
            if (request.signal.aborted || generation.current !== current) return;
            setItems(response.data.items.filter((item) => uid.test(item.signal_uid) && uid.test(item.project_uid)));
            setCursor(response.data.next_cursor);
        } catch {
            if (!request.signal.aborted && generation.current === current) setError(true);
        } finally {
            if (generation.current === current) setPending(false);
        }
    };

    useEffect(() => {
        void load();
        const refresh = () => void load();
        window.addEventListener("focus", refresh);
        return () => {
            generation.current++;
            controller.current?.abort();
            window.removeEventListener("focus", refresh);
        };
    }, [actorScope]);

    const providers = useMemo(() => {
        const names = new Map<string, string>();
        for (const item of items) {
            const key = item.provider.toLowerCase();
            if (!names.has(key)) names.set(key, item.provider_name || item.provider);
        }
        return Array.from(names.entries());
    }, [items]);

    const visibleItems = useMemo(
        () => (selectedProvider === "all" ? items : items.filter((item) => item.provider.toLowerCase() === selectedProvider)),
        [items, selectedProvider]
    );

    return (
        <section className="mx-auto w-full max-w-5xl space-y-5 p-4 md:p-6" aria-label={text("title")}>
            <header className="flex flex-wrap items-start justify-between gap-4 rounded-2xl border border-border/70 bg-card/70 p-5 shadow-sm">
                <div className="flex min-w-0 items-start gap-3.5">
                    <div className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-primary/25 bg-primary/10 text-primary">
                        <IconComponent icon="inbox" size="5" />
                    </div>
                    <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                            <h1 className="text-lg font-semibold tracking-tight text-foreground">{text("title")}</h1>
                            {!pending && !error && (
                                <span className="inline-flex items-center rounded-full border border-border/70 bg-muted/70 px-2 py-0.5 text-xs font-medium text-muted-foreground">
                                    {items.length}
                                </span>
                            )}
                        </div>
                        <p className="text-sm text-muted-foreground">{text("hint")}</p>
                    </div>
                </div>
                <Button
                    variant="outline"
                    size="sm"
                    type="button"
                    disabled={pending}
                    onClick={() => void load()}
                    className="shrink-0 gap-1.5"
                >
                    <IconComponent icon="refresh-cw" size="3.5" className={cn(pending && "animate-spin")} />
                    <span>{t("card.inbox.refresh")}</span>
                </Button>
            </header>

            {providers.length > 1 && (
                <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={text("title")}>
                    <button
                        type="button"
                        onClick={() => setSelectedProvider("all")}
                        className={cn(
                            "rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                            selectedProvider === "all"
                                ? "border-primary/40 bg-primary/15 text-foreground"
                                : "border-border/70 bg-card/50 text-muted-foreground hover:text-foreground"
                        )}
                    >
                        {t("common.All")} ({items.length})
                    </button>
                    {providers.map(([key, label]) => (
                        <button
                            key={key}
                            type="button"
                            onClick={() => setSelectedProvider(key)}
                            className={cn(
                                "rounded-full border px-3 py-1 text-xs font-medium transition-colors",
                                selectedProvider === key
                                    ? "border-primary/40 bg-primary/15 text-foreground"
                                    : "border-border/70 bg-card/50 text-muted-foreground hover:text-foreground"
                            )}
                        >
                            {label}
                        </button>
                    ))}
                </div>
            )}

            {pending && (
                <div className="space-y-3" role="status">
                    <div className="flex items-center gap-2 px-1 text-xs text-muted-foreground">
                        <IconComponent icon="loader-2" size="3.5" className="animate-spin" />
                        <span>{t("card.inbox.loading")}</span>
                    </div>
                    {[0, 1, 2].map((index) => (
                        <div
                            key={index}
                            className="flex items-center justify-between gap-4 rounded-xl border border-border/60 bg-card/50 p-4"
                        >
                            <div className="min-w-0 flex-1 space-y-2">
                                <div className="h-4 w-40 animate-pulse rounded bg-muted/80" />
                                <div className="h-3.5 w-72 max-w-full animate-pulse rounded bg-muted/60" />
                            </div>
                            <div className="h-8 w-24 shrink-0 animate-pulse rounded-lg bg-muted/70" />
                        </div>
                    ))}
                </div>
            )}

            {error && (
                <div
                    role="alert"
                    className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/40 bg-destructive/10 p-4 text-sm text-destructive"
                >
                    <div className="flex items-center gap-2">
                        <IconComponent icon="alert-circle" size="4" />
                        <span>{t("card.inbox.error")}</span>
                    </div>
                    <Button variant="outline" size="sm" type="button" onClick={() => void load()}>
                        {t("common.Retry")}
                    </Button>
                </div>
            )}

            {!pending && !error && !visibleItems.length && (
                <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-border/80 bg-card/30 px-6 py-14 text-center">
                    <div className="mb-3 flex size-12 items-center justify-center rounded-2xl border border-border/70 bg-muted/50 text-muted-foreground">
                        <IconComponent icon="inbox" size="6" />
                    </div>
                    <p className="text-sm font-medium text-foreground">{t("card.inbox.empty")}</p>
                    <p className="mt-1 max-w-md text-xs text-muted-foreground">{text("hint")}</p>
                </div>
            )}

            {!pending && !error && visibleItems.length > 0 && (
                <ul className="space-y-2.5">
                    {visibleItems.map((item) => (
                        <li
                            key={item.signal_uid}
                            className="group flex flex-col gap-3 rounded-xl border border-border/70 bg-card/80 p-4 transition-colors hover:border-primary/40 hover:bg-card sm:flex-row sm:items-center sm:justify-between"
                        >
                            <div className="min-w-0 flex-1 space-y-1.5">
                                <div className="flex flex-wrap items-center gap-2">
                                    <span
                                        className={cn(
                                            "inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-medium",
                                            providerTone(item.provider_name || item.provider)
                                        )}
                                    >
                                        {item.provider_name || item.provider}
                                    </span>
                                    <p className="truncate text-sm font-semibold text-foreground">{item.project_title}</p>
                                </div>
                                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                                    <span className="break-all">
                                        {t("dashboard.personalInbox.sourceReference", {
                                            resource: item.resource_name,
                                            externalId: item.external_id,
                                            provider: item.provider_name || item.provider,
                                        })}
                                    </span>
                                    {item.commit_sha && (
                                        <code className="rounded bg-muted/80 px-1.5 py-0.5 font-mono text-[11px] text-foreground/80">
                                            {item.commit_sha.slice(0, 12)}
                                        </code>
                                    )}
                                </div>
                            </div>
                            <Button
                                variant="secondary"
                                size="sm"
                                type="button"
                                className="shrink-0 gap-1.5 self-start sm:self-center"
                                onClick={() =>
                                    navigate(`${ROUTES.BOARD.MAIN(item.project_uid)}?context=inbox&signal=${encodeURIComponent(item.signal_uid)}`)
                                }
                            >
                                <span>{text("open source")}</span>
                                <IconComponent icon="arrow-up-right" size="3.5" />
                            </Button>
                        </li>
                    ))}
                </ul>
            )}

            {cursor && (
                <div className="flex justify-center pt-1">
                    <Button variant="outline" size="sm" type="button" disabled={pending} onClick={() => void load(cursor)}>
                        {text("next")}
                    </Button>
                </div>
            )}
        </section>
    );
}
