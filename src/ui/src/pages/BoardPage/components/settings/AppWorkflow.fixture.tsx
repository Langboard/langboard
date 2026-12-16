import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AuthUser, Project, ProjectColumn } from "@/core/models";
import { BoardSettingsProvider } from "@/core/providers/BoardSettingsProvider";
import BoardSettingsAppWorkflow from "./BoardSettingsAppWorkflow";
import BoardSettingsApps from "./BoardSettingsApps";
import i18n from "@/i18n";
import "@/assets/styles/main.css";
import { AxiosError } from "axios";
import { api } from "@/core/helpers/Api";
// Controlled transport for local component regressions; this is not deployed E2E.
const writes: unknown[] = [];
const reads: string[] = [];
Object.assign(window, { workflowReads: reads });
let inbound = [{ connection_uid: "connection1", ownership: "personal", state: "connected", revision: "a".repeat(64) }];
let inboundFailed = false;
let consentFailed = false;
let eventPrepared = false;
let resourceRows: { resource_uid: string; resource_type: string; external_resource_id: string; selected: boolean; access_revision: number }[] = [];
let credentialRows: { credential_uid: string; expires_at: string; revoked_at: string | null }[] = [];
const inboundReads: string[] = [];
Object.assign(window, { inboundReads });
const missing = new URLSearchParams(location.search).has("missing");
const invalid = new URLSearchParams(location.search).has("invalid");
const staleColumn = new URLSearchParams(location.search).has("staleColumn");
const cachedFlat = new URLSearchParams(location.search).has("cachedflat");
let releaseComposition: () => void;
const compositionReady = new Promise<void>((resolve) => {
    releaseComposition = resolve;
});
let workflowMapping: Record<string, string> = { active: invalid ? "deleted" : "one" };
let repaired = false;
let legacyAssigned = false;
let disabled = false;
Object.assign(window, { workflowWrites: writes });
api.defaults.adapter = async (config) => {
    if (!config.method || config.method === "get") reads.push(config.url ?? "");
    if (cachedFlat && config.url?.endsWith("/settings/apps/compositions")) await compositionReady;
    if (
        config.method === "get" &&
        config.url?.endsWith("/workflow") &&
        new URLSearchParams(location.search).has("workflowDenied") &&
        reads.filter((url) => url.endsWith("/workflow")).length === 2
    ) {
        throw new AxiosError("Workflow read denied", "ERR_BAD_REQUEST", config, undefined, {
            config,
            status: 403,
            statusText: "Forbidden",
            headers: {},
            data: {},
        });
    }
    if (config.url?.includes("/credentials")) {
        if (config.method === "post") {
            writes.push({ ...JSON.parse(config.data ?? "{}"), url: config.url });
            if (config.url.endsWith("/revoke")) credentialRows = credentialRows.map((row) => ({ ...row, revoked_at: "2026-10-11T06:00:00Z" }));
            else {
                credentialRows = [{ credential_uid: "credential1", expires_at: "2026-10-11T07:00:00Z", revoked_at: null }];
                if (new URLSearchParams(location.search).has("credentialfail"))
                    throw new AxiosError("Issuance response lost", "ERR_BAD_REQUEST", config, undefined, {
                        config,
                        status: 422,
                        statusText: "Error",
                        headers: {},
                        data: {},
                    });
                return { config, status: 200, statusText: "OK", headers: {}, data: { token: "synthetic-once-value" } };
            }
        }
        return { config, status: 200, statusText: "OK", headers: {}, data: { items: credentialRows, next_cursor: null } };
    }
    if (config.url?.includes("/inbound-connections/") && config.url.endsWith("/resources")) {
        if (config.method === "put") {
            const body = JSON.parse(config.data ?? "{}");
            writes.push({ ...body, url: config.url });
            if (new URLSearchParams(location.search).has("resourcefail")) throw new Error("Resource result unknown");
            resourceRows = [
                {
                    resource_uid: "resource1",
                    resource_type: body.resource_type,
                    external_resource_id: body.external_resource_id,
                    selected: body.selected,
                    access_revision: body.selected ? 1 : 2,
                },
            ];
        }
        return {
            config,
            status: 200,
            statusText: "OK",
            headers: {},
            data: {
                app_revision: "a".repeat(64),
                binding_uid: "binding",
                binding_revision: "b".repeat(64),
                resource_types: ["project"],
                items: resourceRows,
                next_cursor: null,
            },
        };
    }
    if (config.url?.endsWith("/inbound-connections")) {
        if (config.method === "post") {
            writes.push({ ...JSON.parse(config.data ?? "{}"), url: config.url });
            inbound = [...inbound, { connection_uid: "connection2", ownership: "personal", state: "connected", revision: "b".repeat(64) }];
        } else inboundReads.push(config.url);
        return { config, status: 200, statusText: "OK", headers: {}, data: { items: inbound, next_cursor: null } };
    }
    if (config.url?.includes("/inbound-connections/") && config.url.endsWith("/disconnect")) {
        writes.push({ ...JSON.parse(config.data ?? "{}"), url: config.url });
        if (new URLSearchParams(location.search).has("connectionfail") && !inboundFailed) {
            inboundFailed = true;
            throw new Error("outcome unknown");
        }
        inbound = inbound.map((item) => ({ ...item, state: "disconnected", revision: "c".repeat(64) }));
        return { config, status: 200, statusText: "OK", headers: {}, data: {} };
    }
    if (config.url?.endsWith("/governance/organizations"))
        return { config, status: 200, statusText: "OK", headers: {}, data: { items: [], next_cursor: null } };
    if (config.url?.endsWith("/connections")) return { config, status: 200, statusText: "OK", headers: {}, data: { items: [], next_cursor: null } };
    if (config.url?.endsWith("/consent") && new URLSearchParams(location.search).has("consentfail") && !consentFailed) {
        consentFailed = true;
        writes.push({ ...JSON.parse(config.data ?? "{}"), url: config.url });
        throw new Error("outcome unknown");
    }
    if (config.method === "post" && config.url?.endsWith("/event-app/consent")) eventPrepared = true;
    if (config.url?.includes("/compositions/") && config.url.endsWith("/disable") && new URLSearchParams(location.search).has("groupdisablefail")) {
        writes.push({ ...JSON.parse(config.data ?? "{}"), url: config.url });
        throw new Error("Group revision changed");
    }
    if (config.url?.endsWith("/disable") && new URLSearchParams(location.search).has("modulewritefail")) {
        writes.push({ ...JSON.parse(config.data ?? "{}"), url: config.url });
        throw new Error("Module outcome unknown");
    }
    if (config.method === "put" || config.method === "post") {
        writes.push({ ...JSON.parse(config.data ?? "{}"), url: config.url });
        if (config.url?.endsWith("/column/legacy/workflow-stage")) legacyAssigned = true;
        if (!config.url?.endsWith("/workflow")) repaired = true;
        else workflowMapping = JSON.parse(config.data ?? "{}").workflow_mapping ?? workflowMapping;
        if (config.url?.endsWith("/disable")) disabled = true;
    }
    if (
        (config.url?.endsWith("/settings/apps") || config.url?.endsWith("/settings/apps/compositions")) &&
        writes.length &&
        new URLSearchParams(location.search).has("storereadfail")
    )
        throw new Error("Store readback lost");
    if (config.url?.endsWith("/settings/apps/compositions") && new URLSearchParams(location.search).has("groupfail"))
        throw new Error("Grouping discovery unavailable");
    if (config.url?.endsWith("/settings/apps") || config.url?.endsWith("/settings/apps/compositions"))
        return {
            config,
            status: 200,
            statusText: "OK",
            headers: {},
            data: fixCatalog({
                compositions: new URLSearchParams(location.search).has("grouped")
                    ? [
                          {
                              key: "review-suite",
                              name: "Review Suite",
                              description: "Independent features in one management view.",
                              revision: "c".repeat(64),
                              module_keys: ["github", "example-erp"],
                          },
                      ]
                    : [],
                apps: [
                    "github",
                    "glitchtip",
                    "dokploy",
                    ...(new URLSearchParams(location.search).has("external") ? ["example-erp"] : []),
                    ...(new URLSearchParams(location.search).has("eventonly") ? ["event-app"] : []),
                ].map(
                    (key) => ({
                        key,
                        version: "1.0.0",
                        app_revision: key === "example-erp" || key === "event-app" ? "a".repeat(64) : null,
                        inbound_connection_management: key === "example-erp",
                        name: { github: "GitHub", glitchtip: "GlitchTip", dokploy: "Dokploy", "event-app": "Event Relay" }[key] ?? "Example ERP",
                        description: new URLSearchParams(location.search).has("blankdescription") ? "   " : "Independent issue tracker",
                        capabilities:
                            key === "event-app"
                                ? ["events.receive"]
                                : ["panels.render", ...(new URLSearchParams(location.search).has("retainedsignal") ? ["signals.read"] : [])],
                        signal_sources: new URLSearchParams(location.search).has("retainedsignal") ? ["github"] : [],
                        is_available: !(key === "example-erp" && new URLSearchParams(location.search).has("consentdisabled")),
                        panel:
                            key === "example-erp" && new URLSearchParams(location.search).has("panel")
                                ? { name: "ERP", url: "https://example.invalid" }
                                : null,
                        binding:
                            key === "github" ||
                            (key === "example-erp" && new URLSearchParams(location.search).has("consent")) ||
                            (key === "event-app" && eventPrepared)
                                ? {
                                      uid: "binding",
                                      revision: "a".repeat(64),
                                      state: !disabled && new URLSearchParams(location.search).has("enabled") ? "enabled" : "disabled",
                                      granted_capabilities:
                                          key === "example-erp" && new URLSearchParams(location.search).has("consentdisabled")
                                              ? ["panels.render"]
                                              : new URLSearchParams(location.search).has("retainedsignal")
                                                ? ["signals.read"]
                                                : [],
                                      stage_transitions_enabled: false,
                                  }
                                : null,
                        resources: {
                            selected_count: key === "github" ? (new URLSearchParams(location.search).has("large") ? 2468 : 2) : 0,
                            access_counts:
                                key === "github" ? { granted: new URLSearchParams(location.search).has("large") ? 1234 : 1, denied: 1 } : {},
                            health_counts: key === "github" ? { healthy: 1, degraded: 1 } : {},
                            connection_counts: key === "github" ? { connected: 2 } : {},
                        },
                        workflow_needs_attention:
                            key === "github" &&
                            !disabled &&
                            new URLSearchParams(location.search).has("enabled") &&
                            workflowMapping.active === "deleted",
                        workflow_requirements: key === "dokploy" || key === "event-app" ? null : { required: ["active", "review", "closed"], optional: [] },
                    })
                ),
            }),
        };
    if (config.url?.endsWith("/workflow") && new URLSearchParams(location.search).has("legacyclosed"))
        return {
            config,
            status: 200,
            statusText: "OK",
            headers: {},
            data: {
                workflow_stages: { closed: { name: "Closed", description: "Operationally completed work", translations: {} } },
                binding: { uid: "binding", revision: "a".repeat(64), workflow_mapping: { closed: workflowMapping.closed ?? "one" } },
                column_names: { one: "Done", legacy: "완료" },
                available_columns: [
                    { uid: "one", name: "Done", workflow_stage: "closed" },
                    { uid: "legacy", name: "완료", workflow_stage: legacyAssigned ? "closed" : null },
                ],
                choices: [
                    {
                        stage: "closed",
                        required: true,
                        stage_active: true,
                        status: "resolved",
                        column_uid: workflowMapping.closed ?? "one",
                        candidates: legacyAssigned ? ["one", "legacy"] : ["one"],
                    },
                ],
            },
        };
    return {
        config,
        status: 200,
        statusText: "OK",
        headers: {},
        data: {
            workflow_stages: {
                active: {
                    name: "In progress",
                    description: "Work underway",
                    translations: { ko: { name: "진행 중", description: "실행 중인 업무" } },
                },
                review: { name: "Review", description: "", translations: {} },
            },
            binding: { uid: "binding", revision: "a".repeat(64), workflow_mapping: workflowMapping },
            column_names: {
                one: staleColumn && reads.filter((url) => url.endsWith("/workflow")).length > 1 ? "Renamed Doing" : "Doing",
                two: "Implementation",
            },
            available_columns: [
                { uid: "two", name: "Implementation", workflow_stage: new URLSearchParams(location.search).has("replace") ? "review" : null },
            ],
            choices: [
                {
                    stage: "active",
                    required: !new URLSearchParams(location.search).has("inactive"),
                    stage_active: !new URLSearchParams(location.search).has("inactive"),
                    status: invalid && workflowMapping.active === "deleted" ? "invalid" : missing && !repaired ? "missing" : "resolved",
                    column_uid: invalid ? workflowMapping.active : missing && !repaired ? null : "one",
                    candidates: (missing || invalid) && !repaired ? [] : ["one", "two"],
                },
            ],
        },
    };
};
// Card-creating consent fixtures: `cardcreate` grants the capability, `opensubmission` also pre-grants it with the users scope.
// Generic, so the catalog literal keeps its own inferred shape.
function fixCatalog<T extends { apps: { key: string; capabilities: string[]; binding: { granted_capabilities: string[]; submission_scope?: "members" | "users" } | null }[] }>(
    catalog: T
): T {
    const open = new URLSearchParams(location.search);
    if (!open.has("cardcreate") && !open.has("opensubmission")) return catalog;
    for (const app of catalog.apps) {
        if (app.key !== "example-erp") continue;
        if (open.has("cardcreate")) app.capabilities = [...app.capabilities, "cards.create"];
        if (open.has("opensubmission") && app.binding) {
            app.binding.granted_capabilities = [...app.binding.granted_capabilities, "cards.create"];
            app.binding.submission_scope = "users";
        }
    }
    return catalog;
}
const base = { created_at: new Date(), updated_at: new Date() };
const readonly = new URLSearchParams(location.search).has("readonly");
const user = AuthUser.Model.fromOne({ ...base, uid: "me", type: "user", firstname: "Test", lastname: "User", username: "test", is_admin: !readonly });
const project = Project.Model.fromOne({
    ...base,
    uid: "fixture",
    title: "Fixture",
    current_auth_role_actions: readonly ? ["read"] : ["*"],
    all_members: [],
    labels: [],
    invited_member_uids: [],
});
if (staleColumn) ProjectColumn.Model.fromOne({ ...base, uid: "one", project_uid: "fixture", name: "Doing" });
await i18n.changeLanguage(new URLSearchParams(location.search).get("lang") ?? "en-US");
const queryClient = new QueryClient();
if (cachedFlat) {
    const { data } = await api.get("/board/fixture/settings/apps");
    queryClient.setQueryData(["board-app-catalog", project.uid, user.uid], data.apps);
}
createRoot(document.getElementById("root")!).render(
    <QueryClientProvider client={queryClient}>
        <BoardSettingsProvider project={project} currentUser={user}>
            <main className="mx-auto max-w-2xl p-4">
                {cachedFlat && <button onClick={() => releaseComposition()}>Release catalog response</button>}
                {new URLSearchParams(location.search).has("store") ? <BoardSettingsApps /> : <BoardSettingsAppWorkflow appKey="github" />}
            </main>
        </BoardSettingsProvider>
    </QueryClientProvider>
);
