import { useCallback, useEffect, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import Button from "@/components/base/Button";
import IconComponent from "@/components/base/IconComponent";
import AppPackageIcon from "@/components/AppPackageIcon";
import SignalTestNotification from "./SignalTestNotification";
import { cn } from "@/core/utils/ComponentUtils";
import { api } from "@/core/helpers/Api";
import useBoardAppCatalog, { type CatalogApp } from "@/controllers/api/board/useBoardAppCatalog";
import BoardSettingsCredentialCustody from "../settings/BoardSettingsCredentialCustody";
import { canHandoffCustody, type CustodyMetadata } from "../settings/appCredentialCustodyState";
import { NOTIFICATION_CONNECT_READY, notificationContextForReady, type NotificationOnboardingContext } from "./notificationOnboarding";

type Connection = { connection_uid: string; state: string; revision: string };
type Page<T> = { items: T[]; next_cursor: string | null };
type Entry = { url: string; origin: string; protocol_version: number };
type Onboarding = {
    connection_uid: string;
    app_key: string;
    app_revision: string;
    connection_revision: string;
    available: boolean;
    entry: Entry | null;
};
type Mode = "personal" | "shared";
type Challenge = {
    kind: Mode;
    challenge_uid: string;
    project_uid?: string;
    state: string;
    revision: number;
    expires_at: string;
    proof_uid: string | null;
    destination_uid: string | null;
    proof: { external_identity: { issuer: string; subject: string }; destination: { display_name: string; external_id: string } } | null;
    challenge_token?: string;
};
type Destination = { kind: Mode; destination_uid: string; revision: number; state: string; display_name: string };
type Subscription = {
    scope: Mode;
    subscription_uid: string;
    destination_uid: string;
    destination_revision: number;
    state: string;
    generation: number;
    event_kinds: string[];
    project_uids: string[];
    private_deadline_project_uids?: string[];
    reminder_project_uids?: string[];
};
const config = { env: { interceptToast: true } as never };
const oneShot = { env: { secretInput: true, interceptToast: true } as never };
const connectionPath = (uid: string) => `/settings/apps/connections/${encodeURIComponent(uid)}`;

export default function SignalPersonalInbox(props: { projectUID?: string; userUID: string; onTestReceipt?: () => void }) {
    return <SignalPersonalInboxContent key={`${props.projectUID ?? "global"}:${props.userUID}`} {...props} />;
}

function SignalPersonalInboxContent({ projectUID, userUID, onTestReceipt }: { projectUID?: string; userUID: string; onTestReceipt?: () => void }) {
    const [t] = useTranslation();
    const text = (key: string) => t(`card.personalInbox.${key}`);
    const isGlobal = !projectUID;
    const boardCatalog = useBoardAppCatalog(projectUID ?? "", userUID, Boolean(projectUID));
    const globalCatalog = useQuery({
        queryKey: ["global-notification-app-catalog", userUID],
        enabled: isGlobal && Boolean(userUID),
        retry: 0,
        staleTime: 30_000,
        refetchOnWindowFocus: false,
        queryFn: async ({ signal }) => {
            const res = await api.get<{ items?: Array<CatalogApp & { revision?: string; is_enabled?: boolean }> }>("/apps/catalog", {
                signal,
                env: { interceptToast: true } as never,
            });
            return (res.data.items ?? []).map((item) => ({
                ...item,
                app_revision: item.app_revision ?? item.revision ?? null,
                is_available: item.is_available ?? item.is_enabled !== false,
                capabilities: item.capabilities ?? [],
            })) as CatalogApp[];
        },
    });
    const catalog = isGlobal ? globalCatalog : boardCatalog;
    const [mode, setMode] = useState<Mode>("personal");
    const [confirmRevoke, setConfirmRevoke] = useState<"destination" | "subscription" | null>(null);
    const [app, setApp] = useState("");
    const [connection, setConnection] = useState("");
    const [connections, setConnections] = useState<Connection[]>([]);
    const [connectionCursor, setConnectionCursor] = useState<string | null>(null);
    const [onboarding, setOnboarding] = useState<Onboarding | null>(null);
    const [custody, setCustody] = useState<CustodyMetadata | null>(null);
    const [custodyBusy, setCustodyBusy] = useState(false);
    const [challenge, setChallenge] = useState<Challenge | null>(null);
    const [destinations, setDestinations] = useState<Destination[]>([]);
    const [subscriptions, setSubscriptions] = useState<Subscription[]>([]);
    const [destCursor, setDestCursor] = useState<string | null>(null);
    const [subCursor, setSubCursor] = useState<string | null>();
    const [destination, setDestination] = useState("");
    const [subscription, setSubscription] = useState("");
    const [deadline, setDeadline] = useState(false);
    const [reminders, setReminders] = useState(false);
    const [privateDeadline, setPrivateDeadline] = useState(false);
    const [recoverySummary, setRecoverySummary] = useState<boolean>();
    const [busy, setBusy] = useState(false);
    const [uncertain, setUncertain] = useState(false);
    const [error, setError] = useState(false);
    const [confirmProof, setConfirmProof] = useState(false);
    const [showConsentReview, setShowConsentReview] = useState(false);
    const [consentConfirmed, setConsentConfirmed] = useState(false);
    const [phase, setPhase] = useState("");
    const ctrl = useRef(new AbortController());
    const generation = useRef(0);
    const writing = useRef(false);
    const popup = useRef<WindowProxy | null>(null);
    const secret = useRef<NotificationOnboardingContext | null>(null);
    const tokenRef = useRef<string | null>(null);
    const ready = useRef<{ origin: string; source: MessageEventSource | null; data: unknown } | null>(null);
    const expiry = useRef<ReturnType<typeof setTimeout> | null>(null);
    const sendReady = useRef<() => void>(() => {});
    const origin = useRef<string | null>(null);
    const posted = useRef(false);
    const uncertainApps = useRef(new Set<string>());
    const pendingLookup = useRef<{ connection: string; section: "challenges" | "subscriptions"; requestID: string } | null>(null);
    origin.current = onboarding?.entry?.origin ?? null;
    const cleanup = useCallback(() => {
        if (expiry.current) clearTimeout(expiry.current);
        expiry.current = null;
        secret.current = null;
        tokenRef.current = null;
        ready.current = null;
        popup.current?.close();
        popup.current = null;
        posted.current = false;
    }, []);
    const fence = useCallback(() => {
        generation.current++;
        ctrl.current.abort();
        ctrl.current = new AbortController();
        cleanup();
        writing.current = false;
        setBusy(false);
    }, [cleanup]);
    useEffect(() => {
        const pagehide = () => {
            generation.current++;
            ctrl.current.abort();
            cleanup();
        };
        window.addEventListener("pagehide", pagehide);
        const receive = (event: MessageEvent) => {
            const win = popup.current;
            const expectedOrigin = origin.current;
            if (posted.current || !win || !expectedOrigin || event.source !== win || event.origin !== expectedOrigin || win.closed) return;
            const data: unknown = event.data;
            if (
                !data ||
                typeof data !== "object" ||
                Array.isArray(data) ||
                Object.keys(data).length !== 2 ||
                !("type" in data) ||
                data.type !== NOTIFICATION_CONNECT_READY ||
                !("receiver_nonce" in data) ||
                typeof data.receiver_nonce !== "string" ||
                !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(data.receiver_nonce)
            )
                return;
            if (ready.current) return;
            ready.current = { origin: event.origin, source: event.source, data: { type: data.type, receiver_nonce: data.receiver_nonce } };
            sendReady.current();
        };
        window.addEventListener("message", receive);
        return () => {
            window.removeEventListener("message", receive);
            window.removeEventListener("pagehide", pagehide);
            pagehide();
        };
    }, [cleanup, fence]);
    const request = async <T,>(url: string, signal: AbortSignal, params?: Record<string, string>) =>
        (await api.get<T>(url, { ...config, signal, params })).data;
    const run = async (action: (signal: AbortSignal, current: number) => Promise<void>) => {
        if (writing.current) return;
        writing.current = true;
        setBusy(true);
        setError(false);
        const current = generation.current,
            signal = ctrl.current.signal;
        try {
            await action(signal, current);
        } catch {
            if (!signal.aborted && current === generation.current) setError(true);
        } finally {
            if (current === generation.current) {
                writing.current = false;
                setBusy(false);
            }
        }
    };
    const alive = (signal: AbortSignal, current: number) => !signal.aborted && current === generation.current;
    const resetConnection = () => {
        setConnection("");
        setOnboarding(null);
        setCustody(null);
        setChallenge(null);
        setDestinations([]);
        setSubscriptions([]);
        setDestCursor(null);
        setSubCursor(undefined);
        setDestination("");
        setSubscription("");
        setRecoverySummary(undefined);
        setDeadline(false);
        setReminders(false);
        setPrivateDeadline(false);
        setConfirmRevoke(null);
        setConfirmProof(false);
        setShowConsentReview(false);
        setConsentConfirmed(false);
        setPhase("");
    };
    const listConnections = (key: string, after?: string, reconcile = false) =>
        run(async (signal, current) => {
            const page = await request<Page<Connection>>(
                `/settings/apps/registry/${encodeURIComponent(key)}/inbound-connections`,
                signal,
                after ? { after } : undefined
            );
            if (!alive(signal, current)) return;
            setConnections((old) => (after ? [...old, ...page.items] : page.items));
            setConnectionCursor(page.next_cursor);
            if (reconcile) {
                uncertainApps.current.delete(key);
                setUncertain(false);
            }
        });
    const chooseApp = (key: string) => {
        fence();
        resetConnection();
        setApp(key);
        setConnections([]);
        setConnectionCursor(null);
        setUncertain(uncertainApps.current.has(key));
        setError(false);
        if (key) void listConnections(key);
    };
    const readSettings = async (uid: string, signal: AbortSignal) => {
        const root = connectionPath(uid);
        const [meta, auth, dest, subs] = await Promise.all([
            request<Onboarding>(`${root}/notification-onboarding`, signal),
            request<CustodyMetadata>(`${root}/credential-custody`, signal),
            request<Page<Destination>>(`${root}/notification-settings`, signal, { section: "destinations" }),
            request<Page<Subscription>>(`${root}/notification-settings`, signal, { section: "subscriptions" }),
        ]);
        return { meta, auth, dest, subs };
    };
    const updateSettingsPages = (dest: Page<Destination>, subs: Page<Subscription>) => {
        setDestinations(dest.items);
        setDestCursor(dest.next_cursor);
        setSubscriptions(subs.items);
        setSubCursor(subs.next_cursor);
    };
    const refresh = (uid = connection) =>
        run(async (signal, current) => {
            const pending = pendingLookup.current;
            if (pending?.connection === uid) {
                await request(`${connectionPath(uid)}/notification-settings`, signal, { section: pending.section, request_id: pending.requestID });
                pendingLookup.current = null;
            }
            const data = await readSettings(uid, signal);
            if (!alive(signal, current)) return;
            setOnboarding(data.meta);
            setCustody(data.auth);
            updateSettingsPages(data.dest, data.subs);
            setRecoverySummary(undefined);
            setUncertain(false);
        });
    const chooseMode = (next: Mode) => {
        if (next === mode || writing.current || custodyBusy) return;
        fence();
        setMode(next);
        setChallenge(null);
        setDestinations([]);
        setSubscriptions([]);
        setDestCursor(null);
        setSubCursor(undefined);
        setDestination("");
        setSubscription("");
        setRecoverySummary(undefined);
        setDeadline(false);
        setReminders(false);
        setPrivateDeadline(false);
        setConfirmProof(false);
        setShowConsentReview(false);
        setConsentConfirmed(false);
        setConfirmRevoke(null);
        setPhase("");
        setOnboarding(null);
        setCustody(null);
        setError(false);
        if (connection) refresh(connection);
    };
    const chooseConnection = (uid: string) => {
        fence();
        resetConnection();
        setConnection(uid);
        setError(false);
        setUncertain(false);
        if (uid) refresh(uid);
    };
    const moreSettings = (section: "destinations" | "subscriptions", after: string) =>
        run(async (signal, current) => {
            if (section === "destinations") {
                const page = await request<Page<Destination>>(`${connectionPath(connection)}/notification-settings`, signal, { section, after });
                if (alive(signal, current)) {
                    setDestinations((old) => [...old, ...page.items]);
                    setDestCursor(page.next_cursor);
                }
            } else {
                const page = await request<Page<Subscription>>(`${connectionPath(connection)}/notification-settings`, signal, { section, after });
                if (alive(signal, current)) {
                    setSubscriptions((old) => [...old, ...page.items]);
                    setSubCursor(page.next_cursor);
                }
            }
        });
    const createConnection = () =>
        run(async (signal, current) => {
            const selected = catalog.data?.find((item) => item.key === app);
            if (!selected?.app_revision) return;
            setUncertain(true);
            try {
                await api.post(
                    `/settings/apps/registry/${encodeURIComponent(app)}/inbound-connections`,
                    { app_revision: selected.app_revision },
                    { ...oneShot, signal }
                );
            } catch {
                if (alive(signal, current)) {
                    uncertainApps.current.add(app);
                    setUncertain(true);
                }
                return;
            }
            const page = await request<Page<Connection>>(`/settings/apps/registry/${encodeURIComponent(app)}/inbound-connections`, signal);
            if (alive(signal, current)) {
                setConnections(page.items);
                setConnectionCursor(page.next_cursor);
                setUncertain(false);
            }
        });
    const begin = () => {
        const entry = onboarding?.available && onboarding.entry;
        if (!entry || entry.protocol_version !== 1 || !canHandoffCustody(custody ?? undefined) || uncertain || writing.current) return;
        let parsed: URL;
        try {
            parsed = new URL(entry.url);
        } catch {
            return;
        }
        if (
            parsed.protocol !== "https:" ||
            parsed.origin !== entry.origin ||
            parsed.username ||
            parsed.password ||
            parsed.search ||
            parsed.hash ||
            /\s/.test(entry.url) ||
            [...entry.url].some((character) => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127)
        )
            return;
        const win = window.open(entry.url, "_blank", "popup,width=560,height=720");
        if (!win) {
            setError(true);
            return;
        }
        popup.current = win;
        void run(async (signal, current) => {
            try {
                const root = connectionPath(connection);
                const [meta, auth] = await Promise.all([
                    request<Onboarding>(`${root}/notification-onboarding`, signal),
                    request<CustodyMetadata>(`${root}/credential-custody`, signal),
                ]);
                if (!alive(signal, current)) return;
                if (
                    !meta.available ||
                    meta.entry?.url !== entry.url ||
                    meta.entry.origin !== entry.origin ||
                    !canHandoffCustody(auth) ||
                    !auth.custody
                )
                    throw new Error("Changed");
                const challengeRequest = crypto.randomUUID();
                pendingLookup.current = { connection, section: "challenges", requestID: challengeRequest };
                setUncertain(true);
                let issued: Challenge;
                try {
                    issued = (
                        await api.post<Challenge>(
                            `${root}/notification-destination-challenges`,
                            {
                                request_id: challengeRequest,
                                expected_connection_revision: meta.connection_revision,
                                kind: mode,
                                ...(mode === "shared" ? { project_uid: projectUID } : {}),
                            },
                            { ...oneShot, signal }
                        )
                    ).data;
                } catch {
                    if (alive(signal, current)) setUncertain(true);
                    const result = await request<Page<Challenge>>(`${root}/notification-settings`, signal, {
                        section: "challenges",
                        request_id: challengeRequest,
                    });
                    if (alive(signal, current)) {
                        pendingLookup.current = null;
                        if (result.items.length === 1 && result.items[0].kind === mode) setChallenge(result.items[0]);
                    }
                    return;
                }
                pendingLookup.current = null;
                if (
                    !alive(signal, current) ||
                    issued.kind !== mode ||
                    !issued.challenge_token ||
                    (mode === "shared" && issued.project_uid !== projectUID)
                )
                    throw new Error("Unavailable");
                tokenRef.current = issued.challenge_token;
                delete issued.challenge_token;
                setChallenge(issued);
                const handoffRequest = crypto.randomUUID();
                let handoff: { handoff_uid: string; state: string };
                try {
                    handoff = (
                        await api.post<{ handoff_uid: string; state: string }>(
                            `/settings/apps/credential-custody/${auth.custody.custody_uid}/handoff`,
                            {
                                expected_revision: auth.custody.revision,
                                request_id: handoffRequest,
                                notification_challenge_uid: issued.challenge_uid,
                                notification_challenge_token: tokenRef.current,
                            },
                            { ...oneShot, signal }
                        )
                    ).data;
                } catch {
                    if (alive(signal, current)) setUncertain(true);
                    await request<CustodyMetadata>(`${root}/credential-custody`, signal);
                    return;
                }
                if (handoff.state !== "delivered") throw new Error("Undelivered");
                const [latest, checked, latestCustody] = await Promise.all([
                    request<Onboarding>(`${root}/notification-onboarding`, signal),
                    request<Challenge>(`/settings/apps/notification-destination-challenges/${issued.challenge_uid}`, signal),
                    request<CustodyMetadata>(`${root}/credential-custody`, signal),
                ]);
                if (
                    !alive(signal, current) ||
                    latest.connection_revision !== meta.connection_revision ||
                    latest.app_revision !== meta.app_revision ||
                    latest.entry?.url !== entry.url ||
                    latest.entry.origin !== entry.origin ||
                    checked.kind !== mode ||
                    checked.project_uid !== issued.project_uid ||
                    checked.state !== "pending" ||
                    checked.expires_at !== issued.expires_at ||
                    latestCustody.last_handoff?.handoff_uid !== handoff.handoff_uid ||
                    latestCustody.last_handoff.state !== "delivered" ||
                    latestCustody.custody?.revision !== auth.custody.revision
                )
                    throw new Error("Changed");
                secret.current = {
                    handoff_uid: handoff.handoff_uid,
                    challenge_uid: issued.challenge_uid,
                    challenge_token: tokenRef.current!,
                    expires_at: checked.expires_at,
                };
                const delay = Date.parse(checked.expires_at) - Date.now();
                if (!Number.isFinite(delay) || delay <= 0) throw new Error("Expired");
                expiry.current = setTimeout(cleanup, delay);
                setPhase("waitingProof");
                setUncertain(false);
                sendReady.current();
            } catch (error) {
                cleanup();
                throw error;
            } finally {
                if (!secret.current && !posted.current) cleanup();
            }
        });
    };
    sendReady.current = () => {
        if (!ready.current || !popup.current || !secret.current || !onboarding?.entry) return;
        const message = notificationContextForReady(ready.current, popup.current, onboarding.entry.origin, secret.current);
        if (!message) {
            cleanup();
            return;
        }
        popup.current.postMessage(message, onboarding.entry.origin);
        ready.current = null;
        secret.current = null;
        tokenRef.current = null;
        posted.current = true;
    };
    const refreshChallenge = () =>
        challenge &&
        run(async (signal, current) => {
            const data = await request<Challenge>(`/settings/apps/notification-destination-challenges/${challenge.challenge_uid}`, signal);
            if (alive(signal, current) && data.kind === mode) {
                setChallenge(data);
                setConfirmProof(false);
            }
        });
    const approve = () =>
        challenge?.kind === mode &&
        challenge?.proof_uid &&
        confirmProof &&
        run(async (signal, current) => {
            setUncertain(true);
            let result: Destination | null = null;
            try {
                result = (
                    await api.post<Destination>(
                        `/settings/apps/notification-destination-challenges/${challenge.challenge_uid}/approve`,
                        { expected_revision: challenge.revision, proof_uid: challenge.proof_uid },
                        { ...oneShot, signal }
                    )
                ).data;
            } catch {
                if (alive(signal, current)) setUncertain(true);
            }
            const [checked, data] = await Promise.all([
                request<Challenge>(`/settings/apps/notification-destination-challenges/${challenge.challenge_uid}`, signal),
                readSettings(connection, signal),
            ]);
            if (alive(signal, current)) {
                setChallenge(checked);
                updateSettingsPages(data.dest, data.subs);
                setConfirmProof(false);
                if (
                    result &&
                    checked.state === "verified" &&
                    checked.destination_uid === result.destination_uid &&
                    data.dest.items.some(
                        (item) => item.destination_uid === result?.destination_uid && item.revision === result?.revision && item.state === "verified"
                    )
                ) {
                    setDestination(result.destination_uid);
                    setUncertain(false);
                }
            }
        });
    const subscriptionsForDestination = (uid: string) => {
        const dest = destinations.find((item) => item.destination_uid === uid && item.kind === mode && item.state === "verified");
        return dest ? subscriptions.filter((item) =>
            item.destination_uid === uid && item.destination_revision === dest.revision && item.state === "enabled" && item.scope === mode
        ) : [];
    };
    const availableSubscriptions = subscriptionsForDestination(destination);
    const selectedSubscription = availableSubscriptions.find((item) => item.subscription_uid === subscription);
    const chooseSubscription = (selected?: Subscription) => {
        setSubscription(selected?.subscription_uid ?? "");
        setRecoverySummary(undefined);
        setDeadline(!!projectUID && !!selected?.event_kinds.includes("card_deadline") && selected.project_uids.includes(projectUID));
        setReminders(mode === "personal" && !!projectUID && !!selected?.reminder_project_uids?.includes(projectUID));
        setPrivateDeadline(mode === "personal" && !!projectUID && !!selected?.private_deadline_project_uids?.includes(projectUID));
        setConfirmRevoke(null);
    };
    const chooseDestination = (uid: string) => {
        setDestination(uid);
        const options = subscriptionsForDestination(uid);
        chooseSubscription(subCursor === null && options.length === 1 ? options[0] : undefined);
    };
    const configure = async (selected: Subscription, includeDeadline: boolean, signal: AbortSignal) => {
        const hasDeadlines = selected.event_kinds.includes("card_deadline");
        const projects = projectUID ? selected.project_uids.filter((uid) => uid !== projectUID) : [...selected.project_uids];
        // Personal activity can already be limited to this board without any deadline consent.
        if (projectUID && (includeDeadline || (mode === "personal" && !hasDeadlines && selected.project_uids.includes(projectUID)))) {
            projects.push(projectUID);
        }
        const reminderProjects = projectUID ? (selected.reminder_project_uids ?? []).filter((uid) => uid !== projectUID) : [...(selected.reminder_project_uids ?? [])];
        if (projectUID && mode === "personal" && reminders) reminderProjects.push(projectUID);
        const privateProjects = projectUID ? (selected.private_deadline_project_uids ?? []).filter((uid) => uid !== projectUID) : [...(selected.private_deadline_project_uids ?? [])];
        if (projectUID && mode === "personal" && includeDeadline && privateDeadline) privateProjects.push(projectUID);
        const kinds =
            mode === "shared"
                ? ["test"]
                : Array.from(new Set([...selected.event_kinds, "test", "card_activity"])).filter(
                      (kind) => kind !== "card_deadline" && kind !== "card_reminder" && kind !== "missed_summary"
                  );
        if (includeDeadline || (hasDeadlines && projects.length > 0)) kinds.push("card_deadline");
        if (mode === "personal" && reminderProjects.length) kinds.push("card_reminder");
        if ((mode === "personal" || kinds.includes("card_deadline")) && (recoverySummary ?? selected.event_kinds.includes("missed_summary"))) {
            kinds.push("missed_summary");
        }
        return (
            await api.post<Subscription>(
                `/settings/apps/notification-subscriptions/${selected.subscription_uid}/scope`,
                {
                    expected_generation: selected.generation,
                    event_kinds: kinds,
                    project_uids: projects,
                    ...(mode === "personal" ? { reminder_project_uids: reminderProjects } : {}),
                    ...(mode === "personal" && (privateDeadline || selected.private_deadline_project_uids?.length)
                        ? { private_deadline_project_uids: privateProjects }
                        : {}),
                },
                { ...oneShot, signal }
            )
        ).data;
    };
    const optIn = () =>
        run(async (signal, current) => {
            setPhase("");
            const selectedDestination = destinations.find(
                (item) => item.destination_uid === destination && item.state === "verified" && item.kind === mode
            );
            if (!selectedDestination) return;
            let selected = selectedSubscription;
            if (subscription && !selected) return;
            if (mode === "shared" && !deadline && (!selected || !selected.project_uids.some((uid) => uid !== projectUID))) return;
            setUncertain(true);
            if (!selected) {
                const requestID = crypto.randomUUID();
                pendingLookup.current = { connection, section: "subscriptions", requestID };
                try {
                    selected = (
                        await api.post<Subscription>(
                            "/settings/apps/notification-subscriptions",
                            {
                                destination_uid: destination,
                                expected_destination_revision: selectedDestination.revision,
                                request_id: requestID,
                                ...(mode === "shared" ? { scope: "shared", project_uids: [projectUID] } : { scope: "personal" }),
                            },
                            { ...oneShot, signal }
                        )
                    ).data;
                } catch {
                    if (alive(signal, current)) setUncertain(true);
                    const reconciled = await request<Page<Subscription>>(`${connectionPath(connection)}/notification-settings`, signal, {
                        section: "subscriptions",
                        request_id: requestID,
                    });
                    if (alive(signal, current)) {
                        pendingLookup.current = null;
                        setSubscriptions(reconciled.items);
                        // A request-ID lookup covers only that creation attempt.
                        setSubCursor(undefined);
                    }
                    return;
                }
                const readback = await request<Page<Subscription>>(`${connectionPath(connection)}/notification-settings`, signal, {
                    section: "subscriptions",
                    request_id: requestID,
                });
                pendingLookup.current = null;
                const receipt = selected;
                const matched = readback.items.find(
                    (item) => item.subscription_uid === receipt.subscription_uid && item.generation === receipt.generation && item.scope === mode
                );
                if (!matched) {
                    if (alive(signal, current)) setUncertain(true);
                    return;
                }
                selected = matched;
            }
            if (!alive(signal, current)) return;
            let result: Subscription | null = null;
            try {
                result = await configure(selected, deadline, signal);
            } catch {
                if (alive(signal, current)) setUncertain(true);
            }
            const data = await readSettings(connection, signal);
            if (alive(signal, current)) {
                updateSettingsPages(data.dest, data.subs);
                setSubscription(selected.subscription_uid);
                if (
                    result &&
                    data.subs.items.some((item) => item.subscription_uid === result?.subscription_uid && item.generation === result?.generation)
                ) {
                    setPhase("saved");
                    setRecoverySummary(undefined);
                    setUncertain(false);
                } else setUncertain(true);
            }
        });
    const revoke = (kind: "destination" | "subscription") =>
        run(async (signal, current) => {
            const dest = destinations.find((item) => item.destination_uid === destination);
            const sub = subscriptions.find((item) => item.subscription_uid === subscription);
            setUncertain(true);
            let result: Destination | Subscription | null = null;
            if (kind === "destination" && dest) {
                try {
                    result = (
                        await api.post<Destination>(
                            `/settings/apps/notification-destinations/${dest.destination_uid}/revoke`,
                            { expected_revision: dest.revision },
                            { ...oneShot, signal }
                        )
                    ).data;
                } catch {
                    if (alive(signal, current)) setUncertain(true);
                }
            } else if (kind === "subscription" && sub) {
                try {
                    result = (
                        await api.post<Subscription>(
                            `/settings/apps/notification-subscriptions/${sub.subscription_uid}/revoke`,
                            { expected_generation: sub.generation },
                            { ...oneShot, signal }
                        )
                    ).data;
                } catch {
                    if (alive(signal, current)) setUncertain(true);
                }
            } else return;
            const data = await readSettings(connection, signal);
            if (alive(signal, current)) {
                updateSettingsPages(data.dest, data.subs);
                if (
                    result &&
                    (kind === "destination"
                        ? data.dest.items.some(
                              (item) =>
                                  item.destination_uid === dest?.destination_uid &&
                                  item.state === "revoked" &&
                                  item.revision === (result as Destination).revision
                          )
                        : data.subs.items.some(
                              (item) =>
                                  item.subscription_uid === sub?.subscription_uid &&
                                  item.state === "revoked" &&
                                  item.generation === (result as Subscription).generation
                          ))
                ) {
                    if (kind === "destination") setDestination("");
                    setSubscription("");
                    setRecoverySummary(undefined);
                    setDeadline(false);
                    setReminders(false);
                    setPrivateDeadline(false);
                    setPhase("");
                    setUncertain(false);
                }
            }
        });
    const availableApps = (catalog.data ?? []).filter(
        (item) => item.capabilities.includes("events.receive") && item.is_available !== false && (isGlobal || item.app_revision)
    );
    const selectedApp = availableApps.find((item) => item.key === app);
    const connectedConnections = connections.filter((item) => item.state === "connected");
    const verifiedDestinations = destinations.filter((item) => item.state === "verified" && item.kind === mode);
    const activeDestination = verifiedDestinations.find((item) => item.destination_uid === destination);
    const custodyApproved = custody?.custody?.state === "enabled";
    const custodyReady = canHandoffCustody(custody ?? undefined);

    // Auto-select the sole notification app to eliminate redundant dropdown selection.
    useEffect(() => {
        if (!app && availableApps.length === 1 && !writing.current) {
            chooseApp(availableApps[0].key);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [availableApps.length, app]);

    // Auto-select the active connected inbound connection when available.
    useEffect(() => {
        if (app && !connection && connectedConnections.length > 0 && !writing.current) {
            chooseConnection(connectedConnections[0].connection_uid);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [app, connection, connectedConnections.length]);

    // Auto-select the first verified destination (and its subscription) for the active mode.
    useEffect(() => {
        if (!connection || verifiedDestinations.length === 0) return;
        if (!destination || !verifiedDestinations.some((item) => item.destination_uid === destination)) {
            chooseDestination(verifiedDestinations[0].destination_uid);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [connection, mode, destinations, subscriptions]);

    // Auto-poll pending challenge proof while waiting for the external messenger popup so users never need manual refresh.
    useEffect(() => {
        if (!challenge || challenge.state !== "pending" || phase !== "waitingProof") return;
        let cancelled = false;
        const poll = async () => {
            if (cancelled || writing.current) return;
            try {
                const latest = (
                    await api.get<Challenge>(`/settings/apps/notification-destination-challenges/${challenge.challenge_uid}`, {
                        ...config,
                        signal: ctrl.current.signal,
                    })
                ).data;
                if (!cancelled && latest.kind === mode && latest.state !== "pending") {
                    setChallenge(latest);
                    setConfirmProof(false);
                }
            } catch {
                // Keep polling quietly until user cancels or challenge expires.
            }
        };
        const timer = setInterval(() => void poll(), 2500);
        const onFocus = () => void poll();
        window.addEventListener("focus", onFocus);
        return () => {
            cancelled = true;
            clearInterval(timer);
            window.removeEventListener("focus", onFocus);
        };
    }, [challenge?.challenge_uid, challenge?.state, phase, mode]);

    const consentScopes = [
        text("consentCardActivity"),
        ...(mode === "personal" ? [text("consentPersonalDestination")] : [text("consentSharedRoom")]),
    ];
    const openConsentReview = () => {
        if (busy || custodyBusy || uncertain || !custodyReady) return;
        setShowConsentReview(true);
        setConsentConfirmed(false);
    };
    const stepDone1 = Boolean(activeDestination);
    const stepDone2 = Boolean(selectedSubscription);

    return (
        <section
            className="space-y-4 rounded-xl border border-border/70 bg-card/80 p-4 shadow-sm"
            aria-busy={busy || custodyBusy}
        >
            {/* Header & Status Pill */}
            <header className="flex items-start justify-between gap-3 border-b border-border/60 pb-3">
                <div className="flex min-w-0 items-center gap-2.5">
                    {selectedApp ? (
                        <AppPackageIcon
                            appKey={selectedApp.key}
                            installation={selectedApp.installation}
                            fallbackUrl={selectedApp.panel?.icon ?? undefined}
                        />
                    ) : (
                        <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/15 text-primary">
                            <IconComponent icon="bell-ring" size="4" />
                        </span>
                    )}
                    <div className="min-w-0">
                        <div className="flex items-center gap-2">
                            <h3 className="truncate text-sm font-semibold text-foreground">{selectedApp?.name ?? text("title")}</h3>
                            {activeDestination ? (
                                <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-emerald-500/35 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-medium text-emerald-300">
                                    <span className="size-1.5 rounded-full bg-emerald-400" />
                                    {selectedSubscription ? t("settings.interfaceText.Notifications on") : t("settings.interfaceText.Destination connected")}
                                </span>
                            ) : (
                                <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-border bg-muted/60 px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
                                    {t("settings.interfaceText.Not connected")}
                                </span>
                            )}
                        </div>
                        <p className="mt-0.5 text-xs text-muted-foreground">{text("help")}</p>
                    </div>
                </div>
                {connection && (
                    <Button size="sm" variant="ghost" className="h-7 shrink-0 px-2 text-xs" aria-label={text("refresh")} disabled={busy || custodyBusy} onClick={() => refresh()}>
                        <IconComponent icon="refresh-cw" size="3.5" className={busy ? "animate-spin" : undefined} />
                    </Button>
                )}
            </header>

            {/* Compact Mode Segmented Control (only shown when board context exists for shared rooms) */}
            {!isGlobal && (
                <>
                    <div className="grid grid-cols-2 gap-1 rounded-lg border border-border/60 bg-muted/35 p-1">
                        {(["personal", "shared"] as const).map((item) => (
                            <button
                                key={item}
                                aria-pressed={mode === item}
                                type="button"
                                disabled={busy || custodyBusy}
                                onClick={() => chooseMode(item)}
                                className={cn(
                                    "flex items-center justify-center gap-1.5 rounded-md px-2.5 py-1.5 text-xs font-medium transition-colors",
                                    mode === item
                                        ? "bg-background text-foreground shadow-sm"
                                        : "text-muted-foreground hover:text-foreground"
                                )}
                            >
                                <IconComponent icon={item === "personal" ? "user" : "users"} size="3.5" />
                                <span>{item === "personal" ? text("personalMode") : text("sharedMode")}</span>
                            </button>
                        ))}
                    </div>
                    {mode === "shared" && <p className="text-xs text-muted-foreground">{text("sharedHelp")}</p>}
                </>
            )}

            {/* Multi-app selector only if more than 1 notification app exists */}
            {availableApps.length > 1 && (
                <label className="block text-xs font-medium text-muted-foreground">
                    {text("app")}
                    <select
                        className="mt-1 w-full rounded-lg border border-input bg-background px-2.5 py-1.5 text-xs text-foreground"
                        value={app}
                        disabled={busy}
                        onChange={(event) => chooseApp(event.target.value)}
                    >
                        <option value="">{text("chooseApp")}</option>
                        {availableApps.map((item) => (
                            <option key={item.key} value={item.key}>
                                {item.name}
                            </option>
                        ))}
                    </select>
                </label>
            )}

            {catalog.isError && <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">{text("error")}</p>}

            {/* 3-Step Visual Progress Indicator */}
            {app && (
                <ol className="grid grid-cols-3 gap-1.5 text-[11px]">
                    {[
                        { num: 1, label: "앱 연결", done: stepDone1 },
                        { num: 2, label: "수신처 승인", done: stepDone1 },
                        { num: 3, label: "알림 받기", done: stepDone2 },
                    ].map((step) => (
                        <li
                            key={step.num}
                            className={cn(
                                "flex items-center gap-1.5 rounded-lg border px-2 py-1.5",
                                step.done
                                    ? "border-emerald-500/30 bg-emerald-500/10 text-emerald-300"
                                    : "border-border/60 bg-muted/25 text-muted-foreground"
                            )}
                        >
                            <span
                                className={cn(
                                    "inline-flex size-4 shrink-0 items-center justify-center rounded-full text-[10px] font-semibold",
                                    step.done ? "bg-emerald-500/25 text-emerald-300" : "bg-muted text-muted-foreground"
                                )}
                            >
                                {step.done ? "✓" : step.num}
                            </span>
                            <span className="truncate font-medium">{step.label}</span>
                        </li>
                    ))}
                </ol>
            )}

            {/* If app selected but no connected connection yet */}
            {app && !connection && !busy && (
                <div className="flex flex-col items-center gap-2.5 rounded-xl border border-dashed border-border/70 bg-muted/20 p-4 text-center">
                    <p className="text-xs text-muted-foreground">{t("settings.interfaceText.No notification connection")}</p>
                    <Button size="sm" disabled={busy || uncertain} onClick={createConnection}>
                        {text("createConnection")}
                    </Button>
                </div>
            )}

            {connection && (
                <div className="space-y-3">
                    {/* Custody setup surfaced inline ONLY when not yet approved */}
                    {!custodyApproved && !custodyReady && (
                        <div className="rounded-xl border border-amber-500/35 bg-amber-500/10 p-3">
                            <p className="mb-2 text-xs font-medium text-amber-200">{text("custodyHelp")}</p>
                            <BoardSettingsCredentialCustody
                                key={connection}
                                connectionUID={connection}
                                userUID={userUID}
                                canConfigure
                                onBusy={setCustodyBusy}
                                showHandoff={false}
                            />
                        </div>
                    )}

                    {onboarding && !onboarding.available && (
                        <p className="rounded-lg border border-border/60 bg-muted/30 px-3 py-2 text-xs text-muted-foreground">{text("unavailable")}</p>
                    )}

                    {/* Step 1 & 2: Connect / Waiting Proof / Approve Proof */}
                    {onboarding?.available && custodyReady && (
                        <div className="space-y-2.5">
                            {!showConsentReview && !consentConfirmed && phase !== "waitingProof" && (!activeDestination || challenge?.state === "awaiting_user_approval") && (
                                <Button size="sm" className="w-full gap-1.5" disabled={busy || custodyBusy || uncertain} onClick={openConsentReview}>
                                    <IconComponent icon="link" size="3.5" />
                                    <span>{text("reviewConnection")}</span>
                                </Button>
                            )}

                            {showConsentReview && (
                                <div className="space-y-3 rounded-xl border border-primary/35 bg-muted/30 p-3.5" aria-label={text("consentTitle")}>
                                    <div className="space-y-0.5">
                                        <h4 className="text-xs font-semibold text-foreground">{text("consentTitle")}</h4>
                                        <p className="text-xs text-muted-foreground">{text("consentHelp")}</p>
                                    </div>
                                    <div className="rounded-lg border border-border/60 bg-background/60 p-2.5 text-xs">
                                        <dl className="mb-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 break-words">
                                            <dt>{text("consentApp")}</dt>
                                            <dd>{selectedApp?.name ?? app}</dd>
                                            {projectUID && <><dt>{text("consentBoard")}</dt><dd>{projectUID}</dd></>}
                                            <dt>{text("consentUser")}</dt>
                                            <dd>{userUID}</dd>
                                            <dt>{text("consentMode")}</dt>
                                            <dd>{text(mode === "personal" ? "personalMode" : "sharedMode")}</dd>
                                            <dt>{text("consentOrigin")}</dt>
                                            <dd>{onboarding.entry?.origin}</dd>
                                        </dl>
                                        <ul className="list-disc space-y-1 pl-4 text-foreground/85">
                                            {consentScopes.map((scope) => (
                                                <li key={scope}>{scope}</li>
                                            ))}
                                        </ul>
                                        <p className="mt-2 text-[11px] text-muted-foreground">{text("consentNoAccess")}</p>
                                    </div>
                                    <label className="flex cursor-pointer items-start gap-2 text-xs text-foreground">
                                        <input
                                            className="mt-0.5 accent-primary"
                                            type="checkbox"
                                            checked={consentConfirmed}
                                            onChange={(event) => setConsentConfirmed(event.target.checked)}
                                        />
                                        <span>{text("consentConfirm")}</span>
                                    </label>
                                    <div className="flex items-center justify-end gap-2">
                                        <Button
                                            size="sm"
                                            variant="ghost"
                                            onClick={() => {
                                                setShowConsentReview(false);
                                                setConsentConfirmed(false);
                                            }}
                                        >
                                            {text("cancelReview")}
                                        </Button>
                                        <Button size="sm" disabled={!consentConfirmed || busy || custodyBusy} onClick={begin}>
                                            {text("connect")}
                                        </Button>
                                    </div>
                                </div>
                            )}

                            {phase === "waitingProof" && challenge?.state === "pending" && (
                                <div role="status" className="flex items-center justify-between gap-3 rounded-xl border border-primary/30 bg-primary/10 px-3.5 py-3 text-xs">
                                    <div className="flex items-center gap-2.5">
                                        <IconComponent icon="loader-circle" size="4" className="shrink-0 animate-spin text-primary" />
                                        <div>
                                            <p className="font-medium text-foreground">{t("settings.interfaceText.Awaiting verification")}</p>
                                            <p className="text-[11px] text-muted-foreground">{t("settings.interfaceText.After verification")}</p>
                                        </div>
                                    </div>
                                    <Button size="sm" variant="outline" className="h-7 shrink-0 px-2 text-[11px]" disabled={busy} onClick={refreshChallenge}>
                                        {text("refreshProof")}
                                    </Button>
                                </div>
                            )}

                            {challenge?.state === "awaiting_user_approval" && challenge.proof && (
                                <div className="space-y-3 rounded-xl border border-emerald-500/40 bg-emerald-500/10 p-3.5">
                                    <div className="space-y-1">
                                        <p className="text-xs font-semibold text-emerald-300">{text("reviewProof")}</p>
                                        <p className="text-sm font-semibold text-foreground">{challenge.proof.destination.display_name}</p>
                                        <p className="truncate text-[11px] text-muted-foreground" title={challenge.proof.external_identity.issuer}>
                                            {t("settings.interfaceText.External account verified")}
                                        </p>
                                    </div>
                                    <label className="flex cursor-pointer items-center gap-2 text-xs text-foreground">
                                        <input
                                            type="checkbox"
                                            className="accent-primary"
                                            checked={confirmProof}
                                            onChange={(event) => setConfirmProof(event.target.checked)}
                                        />
                                        <span>{text("confirmProof")}</span>
                                    </label>
                                    <Button size="sm" className="w-full" disabled={busy || uncertain || !confirmProof} onClick={approve}>
                                        {text("approve")}
                                    </Button>
                                </div>
                            )}
                        </div>
                    )}

                    {/* Step 3: Active Destination & Notification Preferences */}
                    {verifiedDestinations.length > 0 && (
                        <div className="space-y-3 rounded-xl border border-border/70 bg-muted/20 p-3.5">
                            <div className="flex items-center justify-between gap-2">
                                <div className="min-w-0">
                                    <p className="text-[11px] font-medium text-muted-foreground">{text("destination")}</p>
                                    {verifiedDestinations.length === 1 ? (
                                        <p className="truncate text-sm font-semibold text-foreground">
                                            {verifiedDestinations[0].display_name || verifiedDestinations[0].destination_uid}
                                        </p>
                                    ) : (
                                        <select
                                            className="mt-1 w-full rounded-lg border border-input bg-background px-2.5 py-1.5 text-xs text-foreground"
                                            aria-label={text("destination")}
                                            value={destination}
                                            disabled={busy}
                                            onChange={(event) => chooseDestination(event.target.value)}
                                        >
                                            {verifiedDestinations.map((item) => (
                                                <option key={item.destination_uid} value={item.destination_uid}>
                                                    {item.display_name || item.destination_uid}
                                                </option>
                                            ))}
                                        </select>
                                    )}
                                </div>
                                {onboarding?.available && custodyReady && !showConsentReview && (
                                    <Button size="sm" variant="outline" className="h-7 shrink-0 px-2 text-[11px]" disabled={busy || custodyBusy || uncertain} onClick={openConsentReview}>
                                        {t("settings.interfaceText.Add another destination")}
                                    </Button>
                                )}
                            </div>

                            {destination && (
                                <div className="space-y-2.5 border-t border-border/50 pt-3">
                                    <label className="block text-xs text-muted-foreground">
                                        {text("subscription")}
                                        <select
                                            className="mt-1 w-full rounded-lg border border-input bg-background px-2.5 py-1.5 text-xs text-foreground"
                                            aria-label={text("subscription")}
                                            value={selectedSubscription?.subscription_uid ?? ""}
                                            disabled={busy || uncertain}
                                            onChange={(event) => chooseSubscription(availableSubscriptions.find((item) => item.subscription_uid === event.target.value))}
                                        >
                                            <option value="">{text("newSubscription")}</option>
                                            {availableSubscriptions.map((item) => (
                                                <option key={item.subscription_uid} value={item.subscription_uid}>{item.subscription_uid}</option>
                                            ))}
                                        </select>
                                    </label>
                                    {subCursor && (
                                        <Button size="sm" variant="outline" disabled={busy} onClick={() => moreSettings("subscriptions", subCursor)}>
                                            {text("more")}
                                        </Button>
                                    )}
                                    <div className="space-y-1.5 text-xs">
                                        {!isGlobal && (
                                            <label className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-muted/60">
                                                <input
                                                    type="checkbox"
                                                    className="accent-primary"
                                                    checked={deadline}
                                                    onChange={(event) => {
                                                        setDeadline(event.target.checked);
                                                        if (!event.target.checked) setPrivateDeadline(false);
                                                    }}
                                                />
                                                <span>{text("deadline")}</span>
                                            </label>
                                        )}
                                        {!isGlobal && mode === "personal" && (
                                            <label className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-muted/60">
                                                <input
                                                    type="checkbox"
                                                    className="accent-primary"
                                                    checked={reminders}
                                                    onChange={(event) => setReminders(event.target.checked)}
                                                />
                                                <span>{text("cardReminders")}</span>
                                            </label>
                                        )}
                                        {!isGlobal && mode === "personal" && deadline && (
                                            <label className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-muted/60">
                                                <input
                                                    type="checkbox"
                                                    className="accent-primary"
                                                    checked={privateDeadline}
                                                    onChange={(event) => setPrivateDeadline(event.target.checked)}
                                                />
                                                <span>{text("privateDeadline")}</span>
                                            </label>
                                        )}
                                        {(mode === "personal" || deadline || selectedSubscription?.project_uids.some((uid) => uid !== projectUID)) && (
                                            <label className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 hover:bg-muted/60">
                                                <input
                                                    type="checkbox"
                                                    className="accent-primary"
                                                    checked={recoverySummary ?? !!selectedSubscription?.event_kinds.includes("missed_summary")}
                                                    disabled={busy || uncertain}
                                                    onChange={(event) => setRecoverySummary(event.target.checked)}
                                                />
                                                <span>{text("recoverySummary")}</span>
                                            </label>
                                        )}
                                    </div>

                                    <div className="flex flex-wrap items-center gap-2 pt-1">
                                        <Button
                                            size="sm"
                                            className="flex-1"
                                            disabled={
                                                busy ||
                                                uncertain ||
                                                (mode === "shared" && !deadline && !selectedSubscription?.project_uids.some((uid) => uid !== projectUID))
                                            }
                                            onClick={optIn}
                                        >
                                            {text("optIn")}
                                        </Button>
                                        {selectedSubscription && (
                                            <Button
                                                size="sm"
                                                variant="ghost"
                                                className="text-xs text-muted-foreground hover:text-destructive"
                                                disabled={busy || uncertain}
                                                onClick={() => setConfirmRevoke("subscription")}
                                            >
                                                {text("revokeSubscription")}
                                            </Button>
                                        )}
                                        <Button
                                            size="sm"
                                            variant="ghost"
                                            className="text-xs text-muted-foreground hover:text-destructive"
                                            disabled={busy || uncertain}
                                            onClick={() => setConfirmRevoke("destination")}
                                        >
                                            {text("revokeDestination")}
                                        </Button>
                                    </div>

                                    {confirmRevoke && (
                                        <div className="space-y-2 rounded-lg border border-destructive/40 bg-destructive/10 p-3 text-xs">
                                            <p className="text-foreground">{text(confirmRevoke === "destination" ? "confirmRevokeDestination" : "confirmRevokeSubscription")}</p>
                                            <div className="flex items-center gap-2">
                                                <Button
                                                    size="sm"
                                                    variant="destructive"
                                                    disabled={busy || uncertain}
                                                    onClick={() => {
                                                        void revoke(confirmRevoke);
                                                        setConfirmRevoke(null);
                                                    }}
                                                >
                                                    {text("confirm")}
                                                </Button>
                                                <Button size="sm" variant="ghost" onClick={() => setConfirmRevoke(null)}>
                                                    {text("cancel")}
                                                </Button>
                                            </div>
                                        </div>
                                    )}
                                </div>
                            )}
                        </div>
                    )}

                    {phase === "saved" && (
                        <p role="status" className="rounded-lg border border-emerald-500/35 bg-emerald-500/10 px-3 py-2 text-xs text-emerald-300">
                            {text("saved")}
                        </p>
                    )}

                    {/* Collapsible Advanced Controls (Connection UIDs & Credential Custody) */}
                    {(custodyApproved || custodyReady) && (
                        <details className="rounded-xl border border-border/50 bg-muted/15 px-3 py-2 text-xs">
                            <summary className="cursor-pointer font-medium text-muted-foreground hover:text-foreground">
                                {t("settings.interfaceText.Advanced settings")}
                            </summary>
                            <div className="mt-3 space-y-3">
                                {connectedConnections.length > 1 && (
                                    <label className="block text-xs text-muted-foreground">
                                        {text("connection")}
                                        <select
                                            className="mt-1 w-full rounded-lg border border-input bg-background px-2.5 py-1.5 text-xs text-foreground"
                                            value={connection}
                                            disabled={busy}
                                            onChange={(event) => chooseConnection(event.target.value)}
                                        >
                                            {connectedConnections.map((item) => (
                                                <option key={item.connection_uid} value={item.connection_uid}>
                                                    {item.connection_uid}
                                                </option>
                                            ))}
                                        </select>
                                    </label>
                                )}
                                <div className="flex flex-wrap gap-2">
                                    <Button
                                        size="sm"
                                        variant="outline"
                                        disabled={busy}
                                        onClick={() => void listConnections(app, undefined, true)}
                                    >
                                        {text("refreshConnections")}
                                    </Button>
                                    <Button size="sm" variant="outline" disabled={busy || uncertain} onClick={createConnection}>
                                        {text("createConnection")}
                                    </Button>
                                    {connectionCursor && (
                                        <Button size="sm" variant="outline" disabled={busy} onClick={() => void listConnections(app, connectionCursor)}>
                                            {text("more")}
                                        </Button>
                                    )}
                                    {destCursor && (
                                        <Button size="sm" variant="outline" disabled={busy} onClick={() => moreSettings("destinations", destCursor)}>
                                            {text("more")}
                                        </Button>
                                    )}
                                </div>
                                <BoardSettingsCredentialCustody
                                    key={connection}
                                    connectionUID={connection}
                                    userUID={userUID}
                                    canConfigure
                                    onBusy={setCustodyBusy}
                                    showHandoff={false}
                                />
                            </div>
                        </details>
                    )}
                </div>
            )}

            <SignalTestNotification
                context={`${projectUID ?? "global"}:${userUID}`}
                connectionUID={connection}
                destination={activeDestination}
                subscription={selectedSubscription}
                enabled={mode === "personal" && !busy && !uncertain && !error}
                onReceipt={onTestReceipt}
            />
            {uncertain && <p role="alert" className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">{text("uncertain")}</p>}
            {error && <p role="alert" className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-xs text-destructive">{text("error")}</p>}
        </section>
    );
}
