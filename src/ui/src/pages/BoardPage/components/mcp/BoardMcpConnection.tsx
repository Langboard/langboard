import BoardMcpClientInstall from "./BoardMcpClientInstall";
import Button from "@/components/base/Button";
import Checkbox from "@/components/base/Checkbox";
import IconComponent from "@/components/base/IconComponent";
import { api } from "@/core/helpers/Api";
import { useQuery } from "@tanstack/react-query";
import { useRef, useState } from "react";
import { useTranslation } from "react-i18next";

type Scope = "read" | "write";
interface Connection {
    uid: string;
    client_id: string;
}
interface Catalog {
    server: { name: string; transport_url: string | null; resource: string | null; enabled: boolean };
    connections: Connection[];
}
interface ScopeContext {
    board_uid?: string;
    card_uid?: string | null;
    resource_uid?: string | null;
    destination_uid?: string | null;
}
type ConsentState = "pending" | "approved" | "revoked" | "rejected" | "unavailable";
interface Consent {
    connection_uid: string;
    project_uid: string;
    revision: number | null;
    scopes: Scope[];
    available_scopes: Scope[];
    state?: ConsentState;
    scope_context?: ScopeContext;
}
const config = { env: { interceptToast: true } as never };

function BoardConsent({
    connection,
    projectUID,
    projectTitle,
    server,
    userUID,
}: {
    connection: Connection;
    projectUID: string;
    projectTitle: string;
    server: Catalog["server"];
    userUID: string;
}) {
    const [t] = useTranslation();
    const [draft, setDraft] = useState<Scope[] | null>(null);
    const [pending, setPending] = useState(false);
    const [failed, setFailed] = useState(false);
    const writing = useRef(false);
    const path = `/mcp/connections/${encodeURIComponent(connection.uid)}/boards/${encodeURIComponent(projectUID)}`;
    const query = useQuery({
        queryKey: ["native-mcp-board-consent", userUID, connection.uid, projectUID],
        queryFn: async ({ signal }) => (await api.get<Consent>(path, { ...config, signal })).data,
        retry: false,
        staleTime: 0,
        refetchOnWindowFocus: false,
    });
    const consent = query.data;
    const valid =
        consent?.connection_uid === connection.uid &&
        consent.project_uid === projectUID &&
        Array.isArray(consent.scopes) &&
        Array.isArray(consent.available_scopes) &&
        consent.available_scopes.every((scope) => scope === "read" || scope === "write");
    const disabled = pending || query.isFetching || query.isError || failed || !valid;
    const revokeDisabled = pending || query.isFetching || query.isError || failed || !consent?.scopes.length;
    const scopes = draft ?? consent?.scopes ?? [];
    const state: ConsentState =
        consent?.state ??
        (consent?.scopes.length
            ? consent.available_scopes.length
                ? "approved"
                : "unavailable"
            : consent?.revision === 1
              ? "rejected"
              : consent?.revision
                ? "revoked"
                : "pending");
    const stateLabel = {
        pending: t("mcp.Pending approval", { defaultValue: "Pending approval" }),
        approved: t("mcp.Approved", { defaultValue: "Approved" }),
        revoked: t("mcp.Revoked", { defaultValue: "Revoked" }),
        rejected: t("mcp.Rejected", { defaultValue: "Rejected" }),
        unavailable: t("mcp.Unavailable", { defaultValue: "Unavailable" }),
    }[state];
    const scopeDescriptions: Record<Scope, string> = {
        read: t("mcp.Scope read help", { defaultValue: "Read this board's cards and activity." }),
        write: t("mcp.Scope write help", { defaultValue: "Create or update content on this board." }),
    };
    const refresh = async () => {
        const result = await query.refetch();
        setFailed(result.isError);
        if (!result.isError) setDraft(null);
    };
    const save = async (nextScopes: Scope[]) => {
        const revoking = nextScopes.length === 0 && Boolean(consent?.scopes.length);
        if ((revoking ? revokeDisabled : disabled || state === "unavailable") || writing.current || !consent) return;
        writing.current = true;
        setPending(true);
        try {
            await api.put(path, { scopes: nextScopes, expected_revision: consent.revision }, config);
            await refresh();
        } catch {
            setFailed(true);
        } finally {
            writing.current = false;
            setPending(false);
        }
    };
    return (
        <section className="card card-border w-full" aria-busy={pending || query.isFetching}>
            <div className="card-body gap-4 p-4">
                <header className="flex items-start gap-3">
                    <div
                        className="rounded-box bg-base-200 text-base-content/70 flex size-10 shrink-0 items-center justify-center border"
                        aria-hidden="true"
                    >
                        <IconComponent icon="shield-check" size="5" />
                    </div>
                    <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center gap-2">
                            <h3 className="card-title text-base">{t("mcp.Board access")}</h3>
                            <span className="badge badge-sm badge-outline" data-consent-state={state}>
                                {stateLabel}
                            </span>
                        </div>
                        <p className="mt-1 text-xs text-muted-foreground">
                            {t("mcp.Consent review summary", {
                                defaultValue: "Review the app, source, board and requested scopes before approving.",
                            })}
                        </p>
                    </div>
                </header>
                <dl className="rounded-box bg-base-200/40 grid min-w-0 gap-3 border p-3 text-xs sm:grid-cols-[auto_minmax(0,1fr)]">
                    <dt className="font-medium">{t("mcp.App identity", { defaultValue: "Authenticated client" })}</dt>
                    <dd className="break-all">{connection.client_id}</dd>
                    <dt className="font-medium">{t("mcp.Server name")}</dt>
                    <dd className="break-words">{server.name}</dd>
                    <dt className="font-medium">{t("mcp.Registration source", { defaultValue: "Registration source" })}</dt>
                    <dd className="break-all">{server.resource ?? t("mcp.Native connection unavailable")}</dd>
                    <dt className="font-medium">{t("mcp.Board scope", { defaultValue: "Board scope" })}</dt>
                    <dd className="break-words">{projectTitle}</dd>
                    <dt className="font-medium">{t("mcp.Recipient", { defaultValue: "Recipient" })}</dt>
                    <dd>{t("mcp.Current signed-in user", { defaultValue: "Current signed-in user" })}</dd>
                    {consent?.scope_context?.card_uid && (
                        <>
                            <dt className="font-medium">{t("mcp.Card scope", { defaultValue: "Card scope" })}</dt>
                            <dd className="break-all">{consent.scope_context.card_uid}</dd>
                        </>
                    )}
                    {consent?.scope_context?.resource_uid && (
                        <>
                            <dt className="font-medium">{t("mcp.Resource scope", { defaultValue: "Resource scope" })}</dt>
                            <dd className="break-all">{consent.scope_context.resource_uid}</dd>
                        </>
                    )}
                    {consent?.scope_context?.destination_uid && (
                        <>
                            <dt className="font-medium">{t("mcp.Destination scope", { defaultValue: "Destination scope" })}</dt>
                            <dd className="break-all">{consent.scope_context.destination_uid}</dd>
                        </>
                    )}
                </dl>
                <div role="alert" className="alert alert-info alert-soft items-start gap-2 py-3 text-xs">
                    <IconComponent icon="info" size="4" className="mt-0.5 shrink-0" aria-hidden="true" />
                    <span>
                        {t("mcp.Consent before delivery", {
                            defaultValue: "No board or Teams notification access is granted until you approve a scope.",
                        })}
                    </span>
                </div>
                <fieldset className="space-y-2">
                    <legend className="text-xs font-medium">{t("mcp.Requested scopes", { defaultValue: "Requested scopes" })}</legend>
                    <p className="text-xs text-muted-foreground">{t("mcp.Board access help")}</p>
                    <div className="space-y-2">
                        {(["read", "write"] as Scope[]).map((scope) => (
                            <div key={scope} className="rounded-box border p-3">
                                <Checkbox
                                    label={t(`mcp.Scope ${scope}`)}
                                    checked={scopes.includes(scope)}
                                    disabled={disabled || !consent?.available_scopes.includes(scope)}
                                    onCheckedChange={(checked) =>
                                        setDraft(
                                            checked === true
                                                ? [...scopes.filter((value) => value !== scope), scope]
                                                : scopes.filter((value) => value !== scope)
                                        )
                                    }
                                />
                                <p className="mt-1 pl-6 text-xs text-muted-foreground">{scopeDescriptions[scope]}</p>
                            </div>
                        ))}
                    </div>
                </fieldset>
                {(failed || query.isError) && (
                    <p role="alert" className="alert alert-error alert-soft py-2 text-sm">
                        {t("mcp.Refresh required")}
                    </p>
                )}
                {query.isPending && <p role="status">{t("mcp.Loading connections")}</p>}
                <p role="status" className="sr-only">
                    {stateLabel}
                </p>
                <div className="card-actions flex-wrap gap-2">
                    <Button size="sm" disabled={disabled || state === "unavailable" || !scopes.length} onClick={() => void save(scopes)}>
                        {t("mcp.Save board access")}
                    </Button>
                    {state === "pending" && (
                        <Button size="sm" variant="outline" disabled={disabled} onClick={() => void save([])}>
                            {t("mcp.Reject access", { defaultValue: "Reject access" })}
                        </Button>
                    )}
                    <Button size="sm" variant="outline" disabled={revokeDisabled} onClick={() => void save([])}>
                        {t("mcp.Revoke board access")}
                    </Button>
                    <Button size="sm" variant="ghost" disabled={pending || query.isFetching} onClick={() => void refresh()}>
                        {t("mcp.Refresh")}
                    </Button>
                </div>
            </div>
        </section>
    );
}

export default function BoardMcpConnection({
    projectUID,
    projectTitle,
    userUID,
}: {
    projectUID?: string;
    projectTitle?: string;
    userUID: string;
}) {
    const [t] = useTranslation();
    const [selected, setSelected] = useState("");
    const query = useQuery({
        queryKey: ["native-mcp-connections", userUID],
        queryFn: async ({ signal }) => (await api.get<Catalog>("/mcp/connections", { ...config, signal })).data,
        retry: false,
        staleTime: 0,
    });
    const catalog = !query.isError && !query.isFetching ? query.data : undefined;
    const connection = catalog?.connections.find((item) => item.uid === selected);
    const server = catalog?.server;
    const installURL = server?.enabled && server.transport_url?.startsWith("https://") ? server.transport_url : null;
    return (
        <div className="h-full space-y-3 overflow-y-auto p-3" aria-busy={query.isFetching}>
            <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                    <h2 className="text-sm font-semibold">{t("mcp.Langboard connection")}</h2>
                    {projectTitle && <p className="truncate text-xs text-muted-foreground">{projectTitle}</p>}
                </div>
                <Button
                    size="sm"
                    variant="outline"
                    className="h-7 shrink-0 gap-1 px-2 text-xs"
                    disabled={query.isFetching}
                    onClick={() => void query.refetch()}
                >
                    <IconComponent icon="refresh-cw" size="4" />
                    {t("mcp.Refresh connections")}
                </Button>
            </div>
            <p className="text-xs text-muted-foreground">{t("mcp.One connection help")}</p>
            {query.isPending && (
                <p role="status" className="text-xs text-muted-foreground">
                    {t("mcp.Loading connections")}
                </p>
            )}
            {query.isError && (
                <p role="alert" className="text-xs text-destructive">
                    {t("mcp.Refresh required")}
                </p>
            )}
            {catalog && (
                <>
                    {installURL ? (
                        <BoardMcpClientInstall key={`${userUID}:${installURL}`} name={server!.name} url={installURL} resource={server!.resource} />
                    ) : (
                        <p role="status" className="text-sm">
                            {t("mcp.Native connection unavailable")}
                        </p>
                    )}
                    {catalog.connections.length > 0 && projectUID && projectTitle && (
                        <label className="block space-y-1.5 text-xs">
                            <span className="font-medium">{t("mcp.Choose connection")}</span>
                            <select
                                className="w-full rounded-md border bg-background p-2 text-xs"
                                value={selected}
                                onChange={(event) => setSelected(event.target.value)}
                            >
                                <option value="">{t("mcp.Choose connection")}</option>
                                {catalog.connections.map((item) => (
                                    <option key={item.uid} value={item.uid}>
                                        {item.client_id} ({item.uid})
                                    </option>
                                ))}
                            </select>
                        </label>
                    )}
                    {installURL && !catalog.connections.length && (
                        <p role="status" className="text-xs text-muted-foreground">
                            {t("mcp.No verified connections")}
                        </p>
                    )}
                    {connection && projectUID && projectTitle && (
                        <BoardConsent
                            key={`${userUID}:${projectUID}:${connection.uid}`}
                            connection={connection}
                            projectUID={projectUID}
                            projectTitle={projectTitle}
                            server={server!}
                            userUID={userUID}
                        />
                    )}
                </>
            )}
        </div>
    );
}
