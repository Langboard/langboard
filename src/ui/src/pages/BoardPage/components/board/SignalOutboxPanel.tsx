import { Link } from "react-router";
import useAuthStore from "@/core/stores/AuthStore";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import Button from "@/components/base/Button";
import { api } from "@/core/helpers/Api";
import { formatDateTime } from "@/core/utils/LocaleFormat";
import { ROUTES } from "@/core/routing/constants";

interface Receipt {
    dispatch_uid: string;
    created_at: string;
    expires_at: string;
    status: string;
    attempt_count: number;
}
interface Detail extends Receipt {
    content_available: boolean;
    notification: { title?: string; body?: string } | null;
}
type Page = { items: Receipt[]; next_cursor: string | null };
const root = "/settings/apps/notification-outbox";
const statuses = [
    "pending",
    "delivering",
    "transport_delivered",
    "adapter_accepted",
    "confirmed",
    "unknown",
    "rejected",
    "blocked",
    "expired",
    "failed",
];

export default function SignalOutboxPanel({ projectUID, onPermissionDenied }: { projectUID: string; onPermissionDenied: () => void }) {
    const userUID = useAuthStore((state) => state.currentUser?.uid);
    const [t, i18n] = useTranslation();
    const text = (key: string) => t(`card.outbox.${key}`);
    const [items, setItems] = useState<Receipt[]>([]);
    const [cursor, setCursor] = useState<string | null>(null);
    const [detail, setDetail] = useState<Detail | null>(null);
    const [pending, setPending] = useState(false);
    const [error, setError] = useState(false);
    const controller = useRef<AbortController | null>(null);
    const generation = useRef(0);
    const clear = () => {
        setItems([]);
        setCursor(null);
        setDetail(null);
    };
    const run = async (action: (signal: AbortSignal) => Promise<void>) => {
        controller.current?.abort();
        const request = new AbortController();
        controller.current = request;
        const current = ++generation.current;
        setPending(true);
        setError(false);
        try {
            await action(request.signal);
        } catch (error) {
            if (!request.signal.aborted && current === generation.current) {
                clear();
                const status = (error as { response?: { status?: number } })?.response?.status;
                if (status === 401 || status === 403) onPermissionDenied();
                else setError(true);
            }
        } finally {
            if (current === generation.current) setPending(false);
        }
    };
    const load = (after?: string) => {
        setDetail(null);
        void run(async (signal) => {
            const response = await api.get<Page>(root, { signal, params: after ? { after } : undefined });
            if (signal.aborted) return;
            setItems((previous) =>
                after
                    ? [...previous, ...response.data.items.filter((item) => !previous.some((old) => old.dispatch_uid === item.dispatch_uid))]
                    : response.data.items
            );
            setCursor(response.data.next_cursor);
        });
    };
    useEffect(() => {
        const syncVisibility = () => {
            if (document.visibilityState === "visible") {
                load();
                return;
            }
            generation.current++;
            controller.current?.abort();
            clear();
            setPending(false);
        };
        document.addEventListener("visibilitychange", syncVisibility);
        syncVisibility();
        return () => {
            generation.current++;
            controller.current?.abort();
            document.removeEventListener("visibilitychange", syncVisibility);
        };
    }, []);
    const select = (uid: string) => {
        setDetail(null);
        void run(async (signal) => {
            const response = await api.get<Detail>(`${root}/${encodeURIComponent(uid)}`, { signal });
            if (!signal.aborted) setDetail(response.data);
        });
    };
    return (
        <section className="h-full overflow-y-auto p-3" aria-label={text("title")}>
            {userUID && (
                <div className="mb-4 flex items-center justify-between gap-2 rounded-xl border border-border/70 bg-muted/25 px-3 py-2.5 text-xs">
                    <span className="text-muted-foreground">Teams · 예르메스 알림은 계정 설정에서 전역으로 연동합니다.</span>
                    <Link
                        to={ROUTES.ACCOUNT.PREFERENCES}
                        className="shrink-0 font-medium text-primary hover:underline"
                    >
                        알림 설정 →
                    </Link>
                </div>
            )}
            <h2 className="mb-3 flex items-center justify-between gap-2 text-sm font-semibold">
                {text("title")}
                <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => load()}>
                    {text("refresh")}
                </Button>
            </h2>
            <p className="mb-3 text-xs text-muted-foreground">{text("hint")}</p>
            {pending && <p role="status">{text("loading")}</p>}
            {error && <p role="alert">{text("error")}</p>}
            {!pending && !error && !items.length && <p className="text-sm text-muted-foreground">{text("empty")}</p>}
            <div className="space-y-2">
                {items.map((item) => (
                    <button
                        type="button"
                        key={item.dispatch_uid}
                        disabled={pending}
                        onClick={() => select(item.dispatch_uid)}
                        className="flex w-full flex-col gap-1 rounded-md border border-border p-2 text-left hover:bg-accent"
                    >
                        <span className="badge badge-outline">{text(statuses.includes(item.status) ? item.status : "unavailable")}</span>
                        <span className="text-xs">{formatDateTime(new Date(item.created_at), i18n.language)}</span>
                        <span className="text-xs text-muted-foreground">
                            {text("attempts")} {item.attempt_count}
                        </span>
                    </button>
                ))}
            </div>
            {cursor && (
                <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => load(cursor)}>
                    {text("more")}
                </Button>
            )}
            {detail && (
                <div className="mt-3 space-y-2 rounded-md border border-border p-3 text-sm">
                    <p>{text(statuses.includes(detail.status) ? detail.status : "unavailable")}</p>
                    {detail.content_available && detail.notification ? (
                        <>
                            <p className="break-words font-semibold">{detail.notification.title}</p>
                            <p className="whitespace-pre-wrap break-words">{detail.notification.body}</p>
                        </>
                    ) : (
                        <p>{text("contentUnavailable")}</p>
                    )}
                </div>
            )}
        </section>
    );
}
