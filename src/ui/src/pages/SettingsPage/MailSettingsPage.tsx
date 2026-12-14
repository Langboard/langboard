import Button from "@/components/base/Button";
import Card from "@/components/base/Card";
import Input from "@/components/base/Input";
import MailTestMessage from "./MailTestMessage";
import MailDeliveryHistory from "./MailDeliveryHistory";
import { api } from "@/core/helpers/Api";
import { AuthUser } from "@/core/models";
import useAuthStore from "@/core/stores/AuthStore";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";

interface IMailConfiguration {
    server: string;
    port: number;
    starttls: boolean;
    ssl_tls: boolean;
    sender: string;
    username?: string;
    username_configured: boolean;
    password_configured: boolean;
    authentication: "password" | "none";
    source: "environment" | "database";
}
interface IMailDiagnostic {
    checked_at: string;
    success: boolean;
    stages: Record<"dns" | "tcp" | "tls" | "auth", { status: "passed" | "failed" | "skipped" | "not_checked"; code: string | null }>;
    smtp_send_acceptance: "not_checked";
    inbox_delivery: "not_checked";
}
const safeCodes = ["configuration_invalid", "dns_failed", "connection_failed", "tls_failed", "authentication_failed", "timeout"];

export default function MailSettingsPage({ currentUser }: { currentUser: AuthUser.TModel }) {
    const [t] = useTranslation();
    const session = useAuthStore((state) => state.getSessionVersion());
    const isAdmin = useSyncExternalStore(
        useCallback((listener) => currentUser.subscribeFields(["is_admin"], listener), [currentUser]),
        () => currentUser.is_admin
    );
    if (!isAdmin)
        return (
            <p role="alert" className="p-6">
                {t("settings.mail.adminOnly")}
            </p>
        );
    return <MailSettings key={`${currentUser.uid}:${session}`} session={session} />;
}

function MailSettings({ session }: { session: number }) {
    const [t] = useTranslation();
    const [configuration, setConfiguration] = useState<IMailConfiguration | null>(null);
    const [diagnostic, setDiagnostic] = useState<IMailDiagnostic | null>(null);
    const [failure, setFailure] = useState<"load" | "diagnose" | "save" | "permission" | null>(null);
    const [busy, setBusy] = useState<"load" | "diagnose" | "save" | null>("load");
    const [editing, setEditing] = useState(false);
    const [savedNotice, setSavedNotice] = useState(false);
    const [formServer, setFormServer] = useState("");
    const [formPort, setFormPort] = useState("587");
    const [formSender, setFormSender] = useState("");
    const [formUsername, setFormUsername] = useState("");
    const [formPassword, setFormPassword] = useState("");
    const [formStarttls, setFormStarttls] = useState(true);
    const [formSslTls, setFormSslTls] = useState(false);
    const active = useRef(false);
    const pending = useRef(false);
    const revoked = useRef(false);
    const isCurrent = () => active.current && session === useAuthStore.getState().getSessionVersion();

    const revoke = () => {
        if (!isCurrent()) return;
        revoked.current = true;
        setConfiguration(null);
        setDiagnostic(null);
        setFailure("permission");
    };
    const canRequest = () => isCurrent() && !revoked.current;

    const request = async (kind: "load" | "diagnose") => {
        if (!isCurrent() || pending.current || revoked.current) return;
        pending.current = true;
        setBusy(kind);
        setFailure(null);
        if (kind === "diagnose") setDiagnostic(null);
        try {
            // Handle terminal permissions locally, without automatic auth replay or SMTP retries.
            const options = { validateStatus: () => true, env: { interceptToast: true } as never };
            const response =
                kind === "load"
                    ? await api.get<IMailConfiguration>("/settings/mail/configuration", options)
                    : await api.post<IMailDiagnostic>("/settings/mail/diagnostics", undefined, options);
            if (!canRequest()) return;
            if (response.status === 401 || response.status === 403) {
                revoke();
            } else if (response.status !== 200) {
                setFailure(kind === "load" ? "load" : "diagnose");
            } else if (kind === "load") {
                setConfiguration(response.data as IMailConfiguration);
            } else {
                setDiagnostic(response.data as IMailDiagnostic);
            }
        } catch {
            if (canRequest()) setFailure(kind === "load" ? "load" : "diagnose");
        } finally {
            if (isCurrent()) {
                pending.current = false;
                setBusy(null);
            }
        }
    };
    useEffect(() => {
        active.current = true;
        void request("load");
        return () => {
            active.current = false;
        };
    }, []);

    const openEditor = () => {
        if (!configuration) return;
        setFormServer(configuration.server || "");
        setFormPort(String(configuration.port || 587));
        setFormSender(configuration.sender || "");
        setFormUsername("");
        setFormPassword("");
        setFormStarttls(configuration.starttls);
        setFormSslTls(configuration.ssl_tls);
        setSavedNotice(false);
        setFailure(null);
        setEditing(true);
    };

    const saveConfiguration = async (event: React.FormEvent) => {
        event.preventDefault();
        if (!isCurrent() || pending.current || revoked.current) return;
        const parsedPort = Number.parseInt(formPort, 10);
        if (!formServer.trim() || !formSender.trim() || !Number.isInteger(parsedPort) || parsedPort < 1 || parsedPort > 65535) {
            setFailure("save");
            return;
        }
        pending.current = true;
        setBusy("save");
        setFailure(null);
        setSavedNotice(false);
        try {
            const options = { validateStatus: () => true, env: { interceptToast: true } as never };
            const response = await api.put<IMailConfiguration>(
                "/settings/mail/configuration",
                {
                    server: formServer.trim(),
                    port: parsedPort,
                    sender: formSender.trim(),
                    username: formUsername.trim() || null,
                    password: formPassword || null,
                    starttls: formStarttls,
                    ssl_tls: formSslTls,
                },
                options
            );
            if (!canRequest()) return;
            if (response.status === 401 || response.status === 403) {
                revoke();
            } else if (response.status !== 200) {
                setFailure("save");
            } else {
                setConfiguration(response.data as IMailConfiguration);
                setFormPassword("");
                setEditing(false);
                setSavedNotice(true);
            }
        } catch {
            if (canRequest()) setFailure("save");
        } finally {
            if (isCurrent()) {
                pending.current = false;
                setBusy(null);
            }
        }
    };

    const presence = (value: boolean) => t(`settings.mail.${value ? "configured" : "notConfigured"}`);
    return (
        <div className="mx-auto w-full max-w-3xl space-y-4 p-4 sm:p-6">
            <h1 className="text-xl font-semibold">{t("settings.mail.title")}</h1>
            <p className="text-sm text-muted-foreground">{t("settings.mail.environment")}</p>
            {failure && <p role="alert">{failure === "save" ? t("settings.interfaceText.SMTP save failed") : t(`settings.mail.${failure}Error`)}</p>}
            {savedNotice && <p role="status" className="text-sm text-emerald-500">{t("settings.interfaceText.SMTP saved")}</p>}
            {busy === "load" && <p role="status">{t("common.Loading...")}</p>}
            {failure === "load" && <Button onClick={() => void request("load")}>{t("common.Retry")}</Button>}
            {configuration && (
                <Card.Root>
                    <Card.Header className="flex flex-row items-center justify-between gap-2">
                        <Card.Title>{t("settings.mail.configuration")}</Card.Title>
                        {!editing && (
                            <Button type="button" variant="outline" size="sm" disabled={!!busy} onClick={openEditor}>
                                {t("common.Edit")}
                            </Button>
                        )}
                    </Card.Header>
                    <Card.Content>
                        {editing ? (
                            <form className="space-y-4" onSubmit={(e) => void saveConfiguration(e)}>
                                <div className="grid gap-3 sm:grid-cols-2">
                                    <label className="space-y-1 text-sm">
                                        <span className="text-muted-foreground">{t("settings.mail.server")}</span>
                                        <Input value={formServer} onChange={(e) => setFormServer(e.target.value)} required />
                                    </label>
                                    <label className="space-y-1 text-sm">
                                        <span className="text-muted-foreground">{t("settings.mail.port")}</span>
                                        <Input type="number" min={1} max={65535} value={formPort} onChange={(e) => setFormPort(e.target.value)} required />
                                    </label>
                                    <label className="space-y-1 text-sm">
                                        <span className="text-muted-foreground">{t("settings.mail.sender")}</span>
                                        <Input type="email" value={formSender} onChange={(e) => setFormSender(e.target.value)} required />
                                    </label>
                                    <label className="space-y-1 text-sm">
                                        <span className="text-muted-foreground">{t("settings.mail.username")}</span>
                                        <Input
                                            value={formUsername}
                                            onChange={(e) => setFormUsername(e.target.value)}
                                            placeholder={t("settings.interfaceText.Keep current value")}
                                        />
                                    </label>
                                    <label className="space-y-1 text-sm sm:col-span-2">
                                        <span className="text-muted-foreground">{t("settings.mail.password")}</span>
                                        <Input
                                            type="password"
                                            value={formPassword}
                                            onChange={(e) => setFormPassword(e.target.value)}
                                            placeholder={t("settings.interfaceText.Keep current password")}
                                            autoComplete="new-password"
                                        />
                                    </label>
                                </div>
                                <div className="flex flex-wrap items-center gap-4 text-sm">
                                    <label className="inline-flex items-center gap-2">
                                        <input
                                            type="checkbox"
                                            checked={formStarttls}
                                            onChange={(e) => {
                                                setFormStarttls(e.target.checked);
                                                if (e.target.checked) setFormSslTls(false);
                                            }}
                                        />
                                        <span>{t("settings.mail.starttls")}</span>
                                    </label>
                                    <label className="inline-flex items-center gap-2">
                                        <input
                                            type="checkbox"
                                            checked={formSslTls}
                                            onChange={(e) => {
                                                setFormSslTls(e.target.checked);
                                                if (e.target.checked) setFormStarttls(false);
                                            }}
                                        />
                                        <span>{t("settings.mail.ssl_tls")}</span>
                                    </label>
                                </div>
                                <div className="flex items-center justify-end gap-2">
                                    <Button type="button" variant="outline" size="sm" disabled={busy === "save"} onClick={() => setEditing(false)}>
                                        {t("common.Cancel")}
                                    </Button>
                                    <Button type="submit" size="sm" disabled={busy === "save"}>
                                        {t("common.Save")}
                                    </Button>
                                </div>
                            </form>
                        ) : (
                            <dl className="grid gap-3 sm:grid-cols-2">
                                {[
                                    ["server", configuration.server],
                                    ["port", configuration.port],
                                    ["sender", configuration.sender],
                                    ["starttls", presence(configuration.starttls)],
                                    ["ssl_tls", presence(configuration.ssl_tls)],
                                    ["authentication", t(`settings.mail.${configuration.authentication === "password" ? "passwordAuth" : "noAuth"}`)],
                                    ["username", presence(configuration.username_configured)],
                                    ["password", presence(configuration.password_configured)],
                                ].map(([label, value]) => (
                                    <div key={label} className="min-w-0">
                                        <dt className="text-sm text-muted-foreground">{t(`settings.mail.${label}`)}</dt>
                                        <dd className="break-all">{value || "—"}</dd>
                                    </div>
                                ))}
                            </dl>
                        )}
                    </Card.Content>
                </Card.Root>
            )}
            {configuration && (
                <Button disabled={!!busy} onClick={() => void request("diagnose")}>
                    {t(`settings.mail.${busy === "diagnose" ? "testing" : "test"}`)}
                </Button>
            )}
            <p className="text-sm text-muted-foreground">{t("settings.mail.noDelivery")}</p>
            {configuration && <MailTestMessage isCurrent={canRequest} onPermissionDenied={revoke} />}
            {configuration && <MailDeliveryHistory isCurrent={canRequest} onPermissionDenied={revoke} />}
            <div aria-live="polite" aria-atomic="true">
                {diagnostic && (
                    <Card.Root>
                        <Card.Header>
                            <Card.Title>{t(`settings.mail.${diagnostic.success ? "success" : "failed"}`)}</Card.Title>
                            <p>
                                {t("settings.mail.checkedAt")}: <time dateTime={diagnostic.checked_at}>{diagnostic.checked_at}</time>
                            </p>
                        </Card.Header>
                        <Card.Content>
                            <dl className="space-y-3">
                                {(["dns", "tcp", "tls", "auth"] as const).map((stage) => {
                                    const result = diagnostic.stages[stage];
                                    const status = ["passed", "failed", "skipped", "not_checked"].includes(result.status)
                                        ? result.status
                                        : "not_checked";
                                    return (
                                        <div key={stage}>
                                            <dt className="font-medium">{t(`settings.mail.${stage}`)}</dt>
                                            <dd>
                                                {t(`settings.mail.${status}`)}
                                                {result.code && (
                                                    <> · {t(`settings.mail.${safeCodes.includes(result.code) ? result.code : "unknownError"}`)}</>
                                                )}
                                            </dd>
                                        </div>
                                    );
                                })}
                            </dl>
                        </Card.Content>
                    </Card.Root>
                )}
            </div>
        </div>
    );
}
