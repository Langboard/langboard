import Button from "@/components/base/Button";
import Checkbox from "@/components/base/Checkbox";
import Input from "@/components/base/Input";
import { api } from "@/core/helpers/Api";
import { type FormEvent, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

interface Connection {
    name: string;
    issuer: string;
    client_id: string;
    oidc_enabled: boolean;
    scim_enabled: boolean;
    has_client_secret: boolean;
    has_scim_token: boolean;
    group_external_ids: string[];
    group_count: number;
    version: number;
    scim_url: string;
}

interface Settings {
    connections: Connection[];
    deployment: { oidc_issuer: string; scim_issuer: string; oidc_enabled: boolean; scim_enabled: boolean };
    redirect_uri: string;
}

const emptyConnection: Connection = {
    name: "", issuer: "", client_id: "", oidc_enabled: false, scim_enabled: false,
    has_client_secret: false, has_scim_token: false, group_external_ids: [], group_count: 0, version: 0, scim_url: "",
};

export default function IdentitySettingsPage() {
    const [t] = useTranslation();
    const [settings, setSettings] = useState<Settings>();
    const [draft, setDraft] = useState<Connection>();
    const [issuedToken, setIssuedToken] = useState("");
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState<{ key: string; error?: boolean }>();
    const label = (key: string) => t(`settings.identity.${key}`);

    async function load(signal?: AbortSignal) {
        const { data } = await api.get<Settings>("/settings/identity-connections", { signal });
        if (!signal?.aborted) setSettings(data);
    }

    useEffect(() => {
        const abort = new AbortController();
        void load(abort.signal).catch(() => {
            if (!abort.signal.aborted) setMessage({ key: "loadFailed", error: true });
        });
        return () => abort.abort();
    }, []);

    function edit(connection: Connection) {
        setDraft(connection);
        setIssuedToken("");
        setMessage(undefined);
    }

    async function save(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        if (!draft) return;
        const form = new FormData(event.currentTarget);
        setBusy(true);
        setMessage(undefined);
        setIssuedToken("");
        try {
            const { data } = await api.put<{ connection: Connection; scim_token: string | null }>("/settings/identity-connections", {
                name: form.get("name"), issuer: form.get("issuer"), version: draft.version,
                client_id: form.get("client_id"), client_secret: form.get("client_secret") || null,
                oidc_enabled: draft.oidc_enabled, scim_enabled: draft.scim_enabled,
                rotate_scim_token: draft.scim_enabled && (!draft.has_scim_token || form.has("rotate")),
                group_external_ids: String(form.get("group_external_ids") || "").split("\n").map((value) => value.trim()).filter(Boolean),
            });
            setIssuedToken(data.scim_token ?? "");
            setDraft(undefined);
            setSettings((previous) => previous && {
                ...previous,
                connections: [...previous.connections.filter((connection) => connection.issuer !== data.connection.issuer), data.connection]
                    .sort((left, right) => left.name.localeCompare(right.name)),
            });
            setMessage({ key: "saved" });
        } catch {
            setMessage({ key: "saveFailed", error: true });
        } finally {
            setBusy(false);
        }
    }

    async function test(connection: Connection) {
        setBusy(true);
        setMessage(undefined);
        try {
            await api.post("/settings/identity-connections/test", null, { params: { issuer: connection.issuer } });
            setMessage({ key: "testPassed" });
        } catch {
            setMessage({ key: "testFailed", error: true });
        } finally {
            setBusy(false);
        }
    }

    return (
        <div className="mx-auto max-w-3xl space-y-6">
            <div className="flex flex-wrap items-center justify-between gap-3">
                <h2 className="text-xl font-semibold">{label("title")}</h2>
                <Button onClick={() => edit(emptyConnection)} disabled={!settings || busy}>{label("add")}</Button>
            </div>
            {message && <p role={message.error ? "alert" : "status"}>{label(message.key)}</p>}
            {!settings && !message && <p role="status">{t("common.Loading...")}</p>}
            {settings && (
                <>
                    {(settings.deployment.oidc_enabled || settings.deployment.scim_enabled) && (
                        <section className="space-y-2 rounded-lg border p-4">
                            <h3 className="font-medium">{label("deployment")}</h3>
                            {settings.deployment.oidc_enabled && <p className="break-all">{label("oidcProtocol")} · {settings.deployment.oidc_issuer}</p>}
                            {settings.deployment.scim_enabled && <p className="break-all">{label("scimProtocol")} · {settings.deployment.scim_issuer}</p>}
                        </section>
                    )}
                    <div><span className="font-medium">{label("redirect")}</span><p className="break-all font-mono text-sm">{settings.redirect_uri}</p></div>
                    {settings.connections.map((connection) => (
                        <section key={connection.issuer} className="space-y-2 rounded-lg border p-4">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <h3 className="font-medium">{connection.name}</h3>
                                <div className="flex flex-wrap gap-2">
                                    {connection.client_id && <Button variant="outline" disabled={busy} onClick={() => void test(connection)}>{label("test")}</Button>}
                                    <Button variant="outline" disabled={busy} onClick={() => edit(connection)}>{t("common.Edit")}</Button>
                                </div>
                            </div>
                            <p className="break-all text-sm text-muted-foreground">{connection.issuer}</p>
                            <p className="text-sm">{label("oidcProtocol")} · {label(connection.oidc_enabled ? "enabled" : "disabled")}</p>
                            <p className="text-sm">{label("scimProtocol")} · {label(connection.scim_enabled ? "enabled" : "disabled")} · {t("settings.identity.syncedGroups", { count: connection.group_count })}</p>
                            {connection.scim_enabled && <p className="break-all font-mono text-sm">{connection.scim_url}</p>}
                        </section>
                    ))}
                </>
            )}
            {issuedToken && (
                <section className="space-y-2 rounded-lg border p-4">
                    <h3 className="font-medium">{label("token")}</h3>
                    <p className="text-sm">{label("tokenHelp")}</p>
                    <Input readOnly value={issuedToken} aria-label={label("token")} />
                    <Button variant="outline" onClick={() => setIssuedToken("")}>{t("common.Close")}</Button>
                </section>
            )}
            {draft && (
                <form key={draft.issuer} onSubmit={save} className="space-y-4 rounded-lg border p-4">
                    <label className="block space-y-1"><span>{label("name")}</span><Input name="name" defaultValue={draft.name} required maxLength={100} /></label>
                    <label className="block space-y-1"><span>{label("issuer")}</span><Input name="issuer" type="url" defaultValue={draft.issuer} readOnly={!!draft.version} required /></label>
                    <label className="flex items-center gap-2"><Checkbox checked={draft.oidc_enabled} onCheckedChange={(value) => setDraft({ ...draft, oidc_enabled: value === true })} />{label("oidc")}</label>
                    <label className="block space-y-1"><span>{label("clientId")}</span><Input name="client_id" defaultValue={draft.client_id} required={draft.oidc_enabled} /></label>
                    <label className="block space-y-1"><span>{label("clientSecret")}</span><Input name="client_secret" type="password" autoComplete="new-password" placeholder={draft.has_client_secret ? "••••••••" : undefined} /></label>
                    <label className="flex items-center gap-2"><Checkbox checked={draft.scim_enabled} onCheckedChange={(value) => setDraft({ ...draft, scim_enabled: value === true })} />{label("scim")}</label>
                    {draft.scim_enabled && (
                        <>
                            <label className="block space-y-1">
                                <span>{label("groups")}</span>
                                <textarea name="group_external_ids" className="w-full rounded-md border bg-background p-2 font-mono text-sm"
                                    rows={3} defaultValue={draft.group_external_ids.join("\n")} />
                            </label>
                            <p className="text-sm text-muted-foreground">{label("groupHelp")}</p>
                            {draft.has_scim_token && <label className="flex items-center gap-2"><input type="checkbox" name="rotate" />{label("rotate")}</label>}
                        </>
                    )}
                    <div className="flex gap-2">
                        <Button type="submit" disabled={busy}>{t("common.Save")}</Button>
                        <Button type="button" variant="outline" disabled={busy} onClick={() => setDraft(undefined)}>{t("common.Cancel")}</Button>
                    </div>
                </form>
            )}
        </div>
    );
}
