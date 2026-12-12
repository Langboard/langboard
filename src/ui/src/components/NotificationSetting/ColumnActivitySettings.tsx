import Button from "@/components/base/Button";
import { SteppedChoiceSlider } from "@/components/SteppedChoiceSlider";
import { api } from "@/core/helpers/Api";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

const MODES = ["off", "card_created", "card_created_and_arrived"] as const;
export type TColumnActivityMode = (typeof MODES)[number];

const readMode = (value: unknown): TColumnActivityMode => {
    if (!MODES.includes(value as TColumnActivityMode)) {
        return "off";
    }
    return value as TColumnActivityMode;
};

// Lightweight board-level cache so all columns on a board share one GET request
// and stay instantaneously synchronized between the header bell icon and the "..." menu.
type BoardListener = () => void;
const boardPreferencesCache = new Map<string, Record<string, TColumnActivityMode>>();
const boardInFlight = new Map<string, Promise<Record<string, TColumnActivityMode>>>();
const boardListeners = new Map<string, Set<BoardListener>>();

function notifyBoardListeners(projectUID: string) {
    const listeners = boardListeners.get(projectUID);
    if (!listeners) return;
    listeners.forEach((listener) => listener());
}

function setCachedColumnMode(projectUID: string, columnUID: string, mode: TColumnActivityMode) {
    const current = boardPreferencesCache.get(projectUID) ?? {};
    const next = { ...current };
    if (mode === "off") {
        delete next[columnUID];
    } else {
        next[columnUID] = mode;
    }
    boardPreferencesCache.set(projectUID, next);
    notifyBoardListeners(projectUID);
}

function fetchBoardColumnPreferences(projectUID: string): Promise<Record<string, TColumnActivityMode>> {
    const existing = boardInFlight.get(projectUID);
    if (existing) return existing;
    const promise = api
        .get<{ preferences?: Record<string, unknown> }>(
            `/notification/settings/project/${projectUID}/columns/activity`,
            { env: { interceptToast: true } as never }
        )
        .then(({ data }) => {
            const normalized: Record<string, TColumnActivityMode> = {};
            const raw = data?.preferences ?? {};
            for (const [colUID, value] of Object.entries(raw)) {
                const mode = readMode(value);
                if (mode !== "off") {
                    normalized[colUID] = mode;
                }
            }
            boardPreferencesCache.set(projectUID, normalized);
            notifyBoardListeners(projectUID);
            return normalized;
        })
        .catch(() => boardPreferencesCache.get(projectUID) ?? {})
        .finally(() => {
            boardInFlight.delete(projectUID);
        });
    boardInFlight.set(projectUID, promise);
    return promise;
}

export function useColumnActivityMode(projectUID: string, columnUID: string): [TColumnActivityMode, (mode: TColumnActivityMode) => void] {
    const [mode, setMode] = useState<TColumnActivityMode>(
        () => boardPreferencesCache.get(projectUID)?.[columnUID] ?? "off"
    );

    useEffect(() => {
        const sync = () => {
            setMode(boardPreferencesCache.get(projectUID)?.[columnUID] ?? "off");
        };
        let listeners = boardListeners.get(projectUID);
        if (!listeners) {
            listeners = new Set();
            boardListeners.set(projectUID, listeners);
        }
        listeners.add(sync);

        if (!boardPreferencesCache.has(projectUID)) {
            void fetchBoardColumnPreferences(projectUID);
        } else {
            sync();
        }

        return () => {
            listeners?.delete(sync);
        };
    }, [projectUID, columnUID]);

    const updateMode = useCallback(
        (nextMode: TColumnActivityMode) => {
            setCachedColumnMode(projectUID, columnUID, nextMode);
        },
        [projectUID, columnUID]
    );

    return [mode, updateMode];
}

interface IColumnActivitySettingsProps {
    projectUID: string;
    columnUID: string;
    onModeChange?: (mode: TColumnActivityMode) => void;
}

export default function ColumnActivitySettings({ projectUID, columnUID, onModeChange }: IColumnActivitySettingsProps) {
    const [t] = useTranslation();
    const [saved, setSaved] = useState<TColumnActivityMode | null>(null);
    const [draft, setDraft] = useState<TColumnActivityMode>("off");
    const [busy, setBusy] = useState(false);
    const [failed, setFailed] = useState(false);
    const [reload, setReload] = useState(0);
    const writing = useRef(false);
    const url = `/notification/settings/project/${projectUID}/column/${columnUID}/activity`;

    useEffect(() => {
        const controller = new AbortController();
        setSaved(null);
        setFailed(false);
        api.get<{ mode?: unknown }>(url, { signal: controller.signal, env: { interceptToast: true } as never })
            .then(({ data }) => {
                if (controller.signal.aborted) return;
                const mode = readMode(data?.mode);
                setSaved(mode);
                setDraft(mode);
                setCachedColumnMode(projectUID, columnUID, mode);
                onModeChange?.(mode);
            })
            .catch(() => {
                if (!controller.signal.aborted) setFailed(true);
            });
        return () => controller.abort();
    }, [url, projectUID, columnUID, reload]);

    const commit = async (mode: TColumnActivityMode) => {
        if (saved === null || writing.current || mode === saved) return;
        writing.current = true;
        setBusy(true);
        setFailed(false);
        try {
            const { data } = await api.put<{ mode?: unknown }>(url, { mode }, { env: { interceptToast: true } as never });
            const persisted = readMode(data?.mode);
            setSaved(persisted);
            setDraft(persisted);
            setCachedColumnMode(projectUID, columnUID, persisted);
            onModeChange?.(persisted);
        } catch {
            setDraft(saved);
            setFailed(true);
        } finally {
            writing.current = false;
            setBusy(false);
        }
    };

    const choices = [
        {
            id: "off" as const,
            label: t("notification.settings.ColumnOff", { defaultValue: "끔" }),
            hint: t("notification.settings.ColumnOffHint", {
                defaultValue: "이 칼럼의 카드 추가·도착 알림을 받지 않습니다.",
            }),
            color: "#64748b",
        },
        {
            id: "card_created" as const,
            label: t("notification.settings.ColumnCardCreated", { defaultValue: "카드 추가" }),
            hint: t("notification.settings.ColumnCardCreatedHint", {
                defaultValue: "이 칼럼에 새 카드가 추가되면 알림을 받습니다.",
            }),
            color: "#8b5cf6",
        },
        {
            id: "card_created_and_arrived" as const,
            label: t("notification.settings.ColumnCardCreatedAndArrived", { defaultValue: "카드 추가 + 카드 도착" }),
            hint: t("notification.settings.ColumnCardCreatedAndArrivedHint", {
                defaultValue: "이 칼럼에 카드가 추가되거나 다른 칼럼에서 도착하면 알림을 받습니다.",
            }),
            color: "#14b8a6",
        },
    ];

    return (
        <section
            data-testid="column-activity-settings"
            className="w-72 max-w-[calc(100vw-3rem)] space-y-3"
            aria-busy={busy}
        >
            <p className="text-sm font-medium">
                {t("notification.settings.Column activity", { defaultValue: "칼럼 알림" })}
            </p>
            {saved !== null ? (
                <SteppedChoiceSlider
                    choices={choices}
                    value={draft}
                    onChange={setDraft}
                    onCommit={commit}
                    disabled={busy || failed}
                    ariaLabel={t("notification.settings.Column activity", { defaultValue: "칼럼 알림" })}
                />
            ) : !failed ? (
                <p role="status" className="text-sm text-muted-foreground">
                    {t("common.Loading...")}
                </p>
            ) : null}
            {failed && (
                <div role="alert" className="space-y-2 text-sm text-destructive">
                    <p>
                        {t("notification.settings.Unable to load or save column activity settings.", {
                            defaultValue: "칼럼 알림 설정을 불러오거나 저장하지 못했습니다.",
                        })}
                    </p>
                    <Button size="sm" variant="outline" onClick={() => setReload((value) => value + 1)}>
                        {t("notification.settings.Reload settings")}
                    </Button>
                </div>
            )}
            <p className="text-xs text-muted-foreground">
                {t("notification.settings.ColumnDeduplicationHint", {
                    defaultValue: "워크플로우·카드 알림과 겹치는 경우 중복 발송되지 않습니다.",
                })}
            </p>
        </section>
    );
}
