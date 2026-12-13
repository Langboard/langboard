import Button from "@/components/base/Button";
import IconComponent from "@/components/base/IconComponent";
import { cn } from "@/core/utils/ComponentUtils";
import Input from "@/components/base/Input";
import { useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

const clientBadgeClass = "inline-flex size-7 shrink-0 items-center justify-center rounded-md border font-mono text-[11px] font-bold";
const clients = ["ChatGPT", "Claude", "Claude Code", "Antigravity", "Hermes", "OpenClaw", "Z-Code", "Codex", "Cursor", "VS Code"] as const;
type Client = (typeof clients)[number];
const shell = (value: string) => `'${value.replaceAll("'", "'\\''")}'`;

const clientMeta: Record<Client, { badge: string; tone: string; configPath?: string }> = {
    ChatGPT: { badge: "GP", tone: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border-emerald-500/30" },
    Claude: { badge: "CL", tone: "bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-500/30" },
    "Claude Code": { badge: "CC", tone: "bg-orange-500/15 text-orange-700 dark:text-orange-300 border-orange-500/30" },
    Antigravity: {
        badge: "AG",
        tone: "bg-indigo-500/15 text-indigo-700 dark:text-indigo-300 border-indigo-500/30",
        configPath: "~/.gemini/config/mcp_config.json",
    },
    Hermes: {
        badge: "HM",
        tone: "bg-sky-500/15 text-sky-700 dark:text-sky-300 border-sky-500/30",
        configPath: "~/.hermes/config.yaml",
    },
    OpenClaw: { badge: "OC", tone: "bg-rose-500/15 text-rose-700 dark:text-rose-300 border-rose-500/30" },
    "Z-Code": {
        badge: "ZC",
        tone: "bg-violet-500/15 text-violet-700 dark:text-violet-300 border-violet-500/30",
        configPath: "~/.config/zed/settings.json",
    },
    Codex: { badge: "CX", tone: "bg-teal-500/15 text-teal-700 dark:text-teal-300 border-teal-500/30" },
    Cursor: { badge: "CR", tone: "bg-blue-500/15 text-blue-700 dark:text-blue-300 border-blue-500/30" },
    "VS Code": { badge: "VS", tone: "bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 border-cyan-500/30" },
};

export default function BoardMcpClientInstall({ name, url, resource }: { name: string; url: string; resource: string | null }) {
    const [t] = useTranslation();
    const [search, setSearch] = useState("");
    const [client, setClient] = useState<Client | null>(null);
    const [chatgptVariant, setChatgptVariant] = useState<"internal" | "customer">("internal");
    const [copyStatusKey, setCopyStatusKey] = useState("");
    const [copiedTarget, setCopiedTarget] = useState<string | null>(null);
    const searchInput = useRef<HTMLInputElement>(null);
    const backButton = useRef<HTMLButtonElement>(null);

    const customerUrl = useMemo(() => {
        if (/\/mcp\/oauth\/stream\/?$/.test(url)) {
            return url.replace(/\/mcp\/oauth\/stream\/?$/, "/mcp/customer/stream");
        }
        try {
            return new URL("/mcp/customer/stream", url).href;
        } catch {
            return `${url.replace(/\/+$/, "")}/customer`;
        }
    }, [url]);
    const activeChatgptUrl = chatgptVariant === "customer" ? customerUrl : url;
    const serverUrl = client === "ChatGPT" ? activeChatgptUrl : url;
    const chatgptPluginZipName = chatgptVariant === "customer" ? "langboard-customer-chatgpt-plugin.zip" : "langboard-chatgpt-plugin.zip";
    const chatgptPluginZipUrl = `/plugins/${chatgptPluginZipName}`;

    const manual = useMemo(() => JSON.stringify({ mcpServers: { [name]: { url } } }, null, 2), [name, url]);
    const prompt = useMemo(() => t("mcp.Install prompt", { name, url }), [t, name, url]);
    const snippets = useMemo<Record<Client, string>>(() => {
        const antigravityConfig = JSON.stringify({ mcpServers: { [name]: { serverUrl: url } } }, null, 2);
        const zCodeConfig = JSON.stringify({ context_servers: { [name]: { url } } }, null, 2);
        return {
            ChatGPT: activeChatgptUrl,
            Claude: url,
            "Claude Code": `claude mcp add --transport http ${shell(name)} ${shell(url)}`,
            Antigravity: antigravityConfig,
            Hermes: `mcp_servers:\n  ${JSON.stringify(name)}:\n    url: ${JSON.stringify(url)}\n    auth: oauth`,
            OpenClaw: prompt,
            "Z-Code": zCodeConfig,
            Codex: `codex mcp add ${shell(name)} --url ${shell(url)}\ncodex mcp login ${shell(name)}`,
            Cursor: manual,
            "VS Code": JSON.stringify({ servers: { [name]: { type: "http", url } } }, null, 2),
        };
    }, [activeChatgptUrl, manual, name, prompt, url]);

    const cursorConfig = useMemo(
        () => btoa(Array.from(new TextEncoder().encode(JSON.stringify({ url })), (byte) => String.fromCharCode(byte)).join("")),
        [url]
    );
    const installLink = useMemo(
        () =>
            client === "Cursor"
                ? `cursor://anysphere.cursor-deeplink/mcp/install?name=${encodeURIComponent(name)}&config=${encodeURIComponent(cursorConfig)}`
                : client === "VS Code"
                  ? `vscode:mcp/install?${encodeURIComponent(JSON.stringify({ name, type: "http", url }))}`
                  : null,
        [client, cursorConfig, name, url]
    );

    const copy = async (value: string, target = "config") => {
        try {
            await navigator.clipboard.writeText(value);
            setCopyStatusKey("mcp.Copied configuration");
            setCopiedTarget(target);
        } catch {
            setCopyStatusKey("mcp.Copy failed");
            setCopiedTarget(null);
        }
    };

    const filteredClients = clients.filter((item) => item.toLowerCase().includes(search.trim().toLowerCase()));

    const code = (value: string, target = "config") => (
        <div className="space-y-2">
            <pre className="max-w-full overflow-x-auto rounded-lg border bg-muted/70 p-2.5 font-mono text-[11px] leading-relaxed" tabIndex={0}>
                <code>{value}</code>
            </pre>
            <Button size="sm" variant="outline" className="w-full justify-center gap-1.5" onClick={() => void copy(value, target)}>
                <IconComponent icon={copiedTarget === target ? "check" : "copy"} size="4" />
                {t("mcp.Copy config")}
            </Button>
        </div>
    );

    return (
        <section className="shadow-xs min-w-0 space-y-3 rounded-lg border bg-card/60 p-3" aria-label={t("mcp.Install client")}>
            <div className="flex items-center justify-between gap-2">
                <h3 className="text-sm font-semibold">{t("mcp.Install client")}</h3>
                <span
                    className={cn(
                        "inline-flex shrink-0 items-center gap-1 rounded-full bg-emerald-500/15",
                        "px-2 py-0.5 text-[10px] font-medium text-emerald-700 dark:text-emerald-300"
                    )}
                >
                    <span aria-hidden="true" className="size-1.5 rounded-full bg-emerald-500" />
                    {t("mcp.Ready to connect")}
                </span>
            </div>

            <div className="space-y-1.5 rounded-md border bg-muted/40 p-2">
                <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
                    <span className="font-medium">{t("mcp.Server URL")}</span>
                    <span className="rounded bg-background px-1.5 py-0.5 font-mono text-[10px] text-foreground">{name}</span>
                </div>
                <div className="flex items-center gap-1.5">
                    <code className="min-w-0 flex-1 truncate rounded bg-background px-2 py-1 font-mono text-[11px]" title={serverUrl}>
                        {serverUrl}
                    </code>
                    <Button
                        size="sm"
                        variant="outline"
                        className="h-7 shrink-0 gap-1 px-2 text-xs"
                        aria-label={t("mcp.Copy URL")}
                        onClick={() => void copy(serverUrl, "url")}
                    >
                        <IconComponent icon={copiedTarget === "url" ? "check" : "copy"} size="4" />
                        <span>{t("mcp.Copy URL")}</span>
                    </Button>
                </div>
            </div>

            {client ? (
                <div className="space-y-2.5">
                    <Button
                        ref={backButton}
                        size="sm"
                        variant="ghost"
                        className="-ml-1.5 h-7 gap-1 px-1.5 text-xs text-muted-foreground hover:text-foreground"
                        onClick={() => {
                            setClient(null);
                            setCopyStatusKey("");
                            setCopiedTarget(null);
                            requestAnimationFrame(() => searchInput.current?.focus());
                        }}
                    >
                        <IconComponent icon="arrow-left" size="4" />
                        {t("mcp.All clients")}
                    </Button>
                    <div className="flex items-center gap-2">
                        <span aria-hidden="true" className={cn(clientBadgeClass, clientMeta[client].tone)}>
                            {clientMeta[client].badge}
                        </span>
                        <div className="min-w-0">
                            <h4 className="text-sm font-semibold leading-tight">{client}</h4>
                            {clientMeta[client].configPath && (
                                <p className="truncate font-mono text-[10px] text-muted-foreground">
                                    {t("mcp.Configuration file", { path: clientMeta[client].configPath })}
                                </p>
                            )}
                        </div>
                    </div>
                    <p className="text-xs text-muted-foreground">{t(`mcp.Client ${client}`)}</p>
                    {installLink && (
                        <Button size="sm" className="w-full justify-center gap-1.5" asChild>
                            <a href={installLink}>
                                <IconComponent icon="external-link" size="4" />
                                {t("mcp.One click install")}
                            </a>
                        </Button>
                    )}
                    {client === "ChatGPT" && (
                        <div className="space-y-2 rounded-lg border bg-muted/30 p-2.5">
                            <div className="grid grid-cols-2 gap-1" role="group" aria-label={t("mcp.ChatGPT plugin audience")}>
                                <Button
                                    type="button"
                                    size="sm"
                                    aria-pressed={chatgptVariant === "internal"}
                                    variant={chatgptVariant === "internal" ? "default" : "outline"}
                                    className="h-7 min-w-0 truncate px-1.5 text-[11px]"
                                    onClick={() => {
                                        setChatgptVariant("internal");
                                        setCopyStatusKey("");
                                        setCopiedTarget(null);
                                    }}
                                >
                                    {t("mcp.Internal plugin")}
                                </Button>
                                <Button
                                    type="button"
                                    size="sm"
                                    aria-pressed={chatgptVariant === "customer"}
                                    variant={chatgptVariant === "customer" ? "default" : "outline"}
                                    className="h-7 min-w-0 gap-1 truncate px-1.5 text-[11px]"
                                    onClick={() => {
                                        setChatgptVariant("customer");
                                        setCopyStatusKey("");
                                        setCopiedTarget(null);
                                    }}
                                >
                                    <img
                                        src="/images/langboard-customer-icon.png"
                                        alt=""
                                        aria-hidden="true"
                                        className="rounded-xs size-3.5 shrink-0"
                                    />
                                    <span className="truncate">{t("mcp.Customer plugin")}</span>
                                </Button>
                            </div>
                            {chatgptVariant === "customer" ? (
                                <div
                                    className={cn(
                                        "flex items-start gap-2 rounded-md border border-emerald-500/30",
                                        "bg-emerald-500/10 p-2 text-[11px] text-emerald-800 dark:text-emerald-200"
                                    )}
                                >
                                    <img
                                        src="/images/langboard-customer-icon.png"
                                        alt={t("mcp.Customer plugin title")}
                                        className="mt-0.5 size-8 shrink-0 rounded-md"
                                    />
                                    <div className="min-w-0 space-y-0.5">
                                        <p className="font-semibold">{t("mcp.Customer plugin title")}</p>
                                        <p className="leading-snug opacity-90">{t("mcp.Customer plugin access")}</p>
                                    </div>
                                </div>
                            ) : (
                                <p className="text-[11px] text-muted-foreground">{t("mcp.Internal plugin help")}</p>
                            )}
                            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                                <Button
                                    size="sm"
                                    variant="outline"
                                    className="h-auto w-full justify-center gap-1.5 whitespace-normal text-center text-xs"
                                    asChild
                                >
                                    <a href="https://chatgpt.com/plugins" target="_blank" rel="noreferrer">
                                        <IconComponent icon="external-link" size="4" />
                                        {t("mcp.Open ChatGPT Connectors")}
                                    </a>
                                </Button>
                                <Button
                                    size="sm"
                                    variant="secondary"
                                    className="h-auto w-full justify-center gap-1.5 whitespace-normal text-center text-xs"
                                    asChild
                                >
                                    <a href={chatgptPluginZipUrl} download={chatgptPluginZipName}>
                                        <IconComponent icon="download" size="4" />
                                        {t("mcp.Download plugin ZIP")}
                                    </a>
                                </Button>
                            </div>
                            <ol className="list-decimal space-y-0.5 pl-4 text-[11px] leading-snug text-muted-foreground">
                                <li>{t("mcp.Enable developer mode")}</li>
                                <li>{t("mcp.Connect ChatGPT plugin")}</li>
                            </ol>
                        </div>
                    )}
                    {code(snippets[client], `client:${client}`)}
                    {client === "Hermes" && (
                        <Button size="sm" variant="outline" className="w-full justify-center gap-1.5" onClick={() => void copy(prompt, "prompt")}>
                            <IconComponent icon={copiedTarget === "prompt" ? "check" : "sparkles"} size="4" />
                            {t("mcp.Copy install prompt")}
                        </Button>
                    )}
                    <p className="text-[11px] text-muted-foreground">{t("mcp.Complete authentication")}</p>
                </div>
            ) : (
                <div className="space-y-2">
                    <Input
                        ref={searchInput}
                        aria-label={t("mcp.Search clients")}
                        placeholder={t("mcp.Search clients")}
                        value={search}
                        onChange={(event) => setSearch(event.target.value)}
                    />
                    <ul className="space-y-1.5">
                        {filteredClients.map((item) => (
                            <li key={item}>
                                <Button
                                    className={cn(
                                        "h-auto w-full justify-start gap-2.5 whitespace-normal rounded-lg",
                                        "px-2.5 py-2 text-left hover:bg-muted/70"
                                    )}
                                    variant="outline"
                                    onClick={() => {
                                        setClient(item);
                                        setCopyStatusKey("");
                                        setCopiedTarget(null);
                                        requestAnimationFrame(() => backButton.current?.focus());
                                    }}
                                >
                                    <span aria-hidden="true" className={cn(clientBadgeClass, clientMeta[item].tone)}>
                                        {clientMeta[item].badge}
                                    </span>
                                    <span className="min-w-0 flex-1">
                                        <span className="block text-xs font-semibold leading-tight">{item}</span>
                                        <span className="mt-0.5 line-clamp-2 block text-[11px] font-normal leading-snug text-muted-foreground">
                                            {t(`mcp.Client ${item}`)}
                                        </span>
                                    </span>
                                    <IconComponent icon="chevron-right" size="4" className="shrink-0 text-muted-foreground" />
                                </Button>
                            </li>
                        ))}
                    </ul>
                    {!filteredClients.length && (
                        <p role="status" className="text-xs text-muted-foreground">
                            {t("mcp.No clients")}
                        </p>
                    )}
                </div>
            )}

            <details
                className="rounded-md border bg-muted/20 px-2.5 py-2"
                onToggle={() => {
                    setCopyStatusKey("");
                    setCopiedTarget(null);
                }}
            >
                <summary className="cursor-pointer text-xs font-medium text-muted-foreground hover:text-foreground">{t("mcp.Advanced")}</summary>
                <div className="mt-2 space-y-2">
                    <p className="text-[11px] text-muted-foreground">{t("mcp.Advanced help")}</p>
                    {resource && (
                        <p className="break-all text-[11px]">
                            {t("mcp.OAuth resource")}: <code className="font-mono">{resource}</code>
                        </p>
                    )}
                    {code(manual, "adv-manual")}
                    {code(snippets["Claude Code"], "adv-claude")}
                </div>
            </details>

            {copyStatusKey && (
                <p role="status" className="rounded-md bg-emerald-500/10 px-2.5 py-1.5 text-xs font-medium text-emerald-700 dark:text-emerald-300">
                    {t(copyStatusKey)}
                </p>
            )}
            <p className="text-[11px] text-muted-foreground">{t("mcp.Install verification help")}</p>
        </section>
    );
}
