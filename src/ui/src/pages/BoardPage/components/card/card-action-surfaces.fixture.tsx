import { Suspense, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router";
import { DndProvider } from "react-dnd";
import { HTML5Backend } from "react-dnd-html5-backend";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BoardController, useBoardController } from "@/core/providers/BoardController";
import RelationshipTypePicker from "../board/RelationshipTypePicker";
import { AuthUser, GlobalRelationshipType, Project, ProjectCard, User } from "@/core/models";
import useAuthStore from "@/core/stores/AuthStore";
import { api } from "@/core/helpers/Api";
import { AxiosError } from "axios";
import Toast from "@/components/base/Toast";
import Dialog from "@/components/base/Dialog";
import BoardCard from "./BoardCard";
import { BoardCardSectionSaveProvider } from "./BoardCardSectionSaveProvider";
import i18n from "@/i18n";
import "@/core/injection";
import "@/assets/styles/main.css";

const params = new URLSearchParams(location.search);
const calls: { url?: string; method?: string; data: unknown; sections?: string }[] = [];
Object.assign(window, { managerCalls: calls });
const now = new Date();
const user = AuthUser.Model.fromOne({ uid: "action-user", created_at: now, updated_at: now });
useAuthStore.setState({ state: "loaded", pageLoaded: true, currentUser: user });
const relationshipUI = params.has("relationships");
const edges = params.has("unloaded")
    ? [{ uid: "older", parent_card_uid: "action-card", child_card_uid: "unloaded-card", relationship_type_uid: "contains" }]
    : [];
if (relationshipUI) {
    const saved = sessionStorage.getItem("saved-relationship");
    if (saved) edges.push(JSON.parse(saved));
    GlobalRelationshipType.Model.fromOne({
        uid: "blocks",
        parent_name: "Prerequisite",
        child_name: "Dependent",
        machine_semantic: "blocks",
        is_active: true,
        created_at: now,
        updated_at: now,
    });
    GlobalRelationshipType.Model.fromOne({
        uid: "contains",
        parent_name: "Parent",
        child_name: "Child",
        machine_semantic: "contains",
        is_active: true,
        created_at: now,
        updated_at: now,
    });
    if (params.has("cycle"))
        edges.push({ uid: "reverse", parent_card_uid: "action-other", child_card_uid: "action-card", relationship_type_uid: "blocks" });
    Object.assign(window, {
        relationshipState: () => ["action-card", "action-other"].map((uid) => ProjectCard.Model.getModel(uid)?.relationships.map((edge) => edge.uid)),
    });
    ProjectCard.Model.fromOne({
        uid: "action-other",
        title: "Other card",
        project_uid: "action-project",
        created_at: now,
        updated_at: now,
        archived_at: params.has("archived") ? now : undefined,
    });
}
const privateUI = params.has("private-ui");
const reviewEvidence = params.has("review-evidence");
const reviewCheckitemTitle = "Run smoke <QA> & verify {{target}}";
const owner = User.Model.fromOne({ uid: user.uid, type: "user", username: "owner", firstname: "Owner", created_at: now, updated_at: now });
const colleague = User.Model.fromOne({
    uid: "private-colleague",
    type: "user",
    username: "colleague",
    firstname: "Colleague",
    membership_classification: "internal",
    created_at: now,
    updated_at: now,
});
const outsider = User.Model.fromOne({
    uid: "private-outsider",
    type: "user",
    username: "outsider",
    firstname: "Outsider",
    membership_classification: "external",
    created_at: now,
    updated_at: now,
});
if (privateUI) Project.Model.fromOne({ uid: "action-project", all_members: [owner], created_at: now, updated_at: now });
Object.assign(window, {
    privateUI: {
        classifyColleague: (classification: "internal" | "external") => {
            User.Model.fromOne({
                uid: colleague.uid,
                type: "user",
                firstname: colleague.firstname,
                created_at: now,
                updated_at: now,
                membership_classification: classification,
            });
        },
        setVisibility: (visibility: "PRIVATE" | "INTERNAL" | "SHARED") => {
            ProjectCard.Model.fromOne({
                uid: "action-card",
                visibility,
                can_change_visibility: visibility !== "PRIVATE",
                visibility_revision: now.toISOString(),
                visibility_choices: visibility === "PRIVATE" ? ["PRIVATE"] : ["INTERNAL", "SHARED"],
            } as ProjectCard.Interface);
        },
        setMembers: (kind: "solo" | "internal" | "external") => {
            const members = kind === "solo" ? [owner] : kind === "internal" ? [owner, colleague] : [owner, colleague, outsider];
            Project.Model.getModel("action-project")!.all_members = members;
            ProjectCard.Model.getModel("action-card")!.project_members = members;
        },
        snapshot: () => ({ visibility: ProjectCard.Model.getModel("action-card")!.visibility }),
    },
});
let linked = true;
let revision = 3;
let selected = ["resource"];
let answered = false;
let runtimeState = "authorized";
let agentAvailable = !params.has("no-agent");
let pendingAgentRead: Promise<void> | undefined;
let releaseAgentRead: (() => void) | undefined;
Object.assign(window, {
    revokeAgentReport: () => {
        agentAvailable = false;
        pendingAgentRead = new Promise((resolve) => {
            releaseAgentRead = resolve;
        });
    },
    releaseAgentReport: () => {
        releaseAgentRead?.();
        releaseAgentRead = undefined;
        pendingAgentRead = undefined;
    },
});
let deletedAttachment = params.has("deleted-attachment");
let reminderRevision = 1;
let reminderAnchor = "2031-01-01T09:00:00Z";
let failNextReminderRead = false;
api.defaults.adapter = async (config) => {
    const url = config.url ?? "";
    const data = config.data ? JSON.parse(config.data) : null;
    calls.push({ url, method: config.method, data, sections: config.params?.sections });
    if (relationshipUI && url.endsWith("/relationships/patch")) {
        const response = { config, status: 200, statusText: "OK", headers: {} };
        const [{ parent_ref, child_ref, relationship_type_uid }] = data.add_edges;
        if (params.has("cycle")) {
            throw new AxiosError("Cycle", undefined, config, undefined, { ...response, status: 400, data: { code: "VA0000" } });
        }
        const edge = { uid: "saved", parent_card_uid: parent_ref, child_card_uid: child_ref, relationship_type_uid };
        edges.push(edge);
        sessionStorage.setItem("saved-relationship", JSON.stringify(edge));
        return {
            ...response,
            data: { anchor_card_uid: "action-card", created_relationships: [edge], created_cards: [], removed_relationship_uids: [] },
        };
    }
    if (relationshipUI && config.method === "put" && url.endsWith("/relationships")) {
        edges.splice(0);
        sessionStorage.removeItem("saved-relationship");
        return { config, status: 200, statusText: "OK", headers: {}, data: { relationships: [] } };
    }
    if (params.has("reminder-conflict") && /\/reminders(?:\/reminder-fixture)?$/.test(url)) {
        const response = { config, status: 200, statusText: "OK", headers: {} };
        const reject = (status: number) =>
            new AxiosError("Synthetic reminder error", undefined, config, undefined, { ...response, status, data: {} });
        if (config.method === "put") {
            if (data.expected_revision !== reminderRevision) throw reject(409);
            if (reminderRevision === 1) {
                reminderRevision = 2;
                reminderAnchor = "2031-01-03T09:00:00Z";
                failNextReminderRead = true;
                throw reject(409);
            }
            reminderRevision++;
            reminderAnchor = data.schedule.anchor;
            return { ...response, data: {} };
        }
        if (failNextReminderRead) {
            failNextReminderRead = false;
            throw reject(503);
        }
        return {
            ...response,
            data: {
                items: [
                    {
                        uid: "reminder-fixture",
                        revision: reminderRevision,
                        shared: false,
                        enabled: true,
                        schedule: { timezone: "UTC", anchor: reminderAnchor, frequency: "once", interval: 1 },
                    },
                ],
                next_cursor: null,
            },
        };
    }
    if (config.params?.sections?.includes("agent_execution")) await pendingAgentRead;
    if (params.has("error") && config.method !== "get") throw new Error("Synthetic manager write failure");
    let result: unknown = { records: [], items: [], next_cursor: null };
    if (url.endsWith("/card/action-card/attachments/deleted")) {
        result = { items: deletedAttachment ? [{ uid: "last-file", name: "last-file.txt" }] : [] };
    } else if (config.method === "post" && url.endsWith("/card/action-card/attachment/last-file/restore")) {
        deletedAttachment = false;
        // The restore endpoint returns a flat attachment before the socket supplies its user.
        result = {
            uid: "last-file",
            card_uid: "action-card",
            name: "last-file.txt",
            url: "/last-file.txt",
            order: 0,
            created_at: now,
            updated_at: now,
        };
    } else if (url.endsWith("/unlink")) {
        linked = false;
        revision++;
    } else if (config.method === "post" && url.endsWith("/signals")) {
        linked = true;
        revision++;
    } else if (config.method === "put") {
        selected = data.resource_uids;
        revision++;
    } else if (url.endsWith("/responses")) answered = true;
    else if (url.endsWith("/stop")) runtimeState = "stop_requested";
    if (/\/card\/action-(card|other)$/.test(url))
        result = {
            card: {
                uid: url.split("/").at(-1),
                project_uid: "action-project",
                title: relationshipUI && url.endsWith("/action-other") ? "Other card" : "Native action card",
                ...(relationshipUI
                    ? { relationships: edges.filter((edge) => [edge.parent_card_uid, edge.child_card_uid].includes(url.split("/").at(-1)!)) }
                    : {}),
                created_at: now,
                updated_at: now,
                visibility: params.has("private") || privateUI ? "PRIVATE" : "PROJECT",
                ...(privateUI ? { project_members: [owner], member_uids: [owner.uid], visibility_choices: ["PRIVATE"] } : {}),
                current_auth_role_actions: params.has("readonly") ? [] : ["update", "card_update"],
                count_comment: 0,
                last_change_seq: 7,
                description: { content: privateUI ? "Native private card body" : params.has("with-body") ? "Card body" : "" },
                work_state: {
                    ...(reviewEvidence
                        ? {
                              verification_state: "partial",
                              verification: {
                                  source_change_seq: 7,
                                  evidence: [
                                      {
                                          reference: "source-test.log",
                                          source_revision: "abc123",
                                          environment: "local-only",
                                          checkitem_uid: "acceptance",
                                      },
                                  ],
                                  required_checkitem_uids: ["acceptance", "missing-item"],
                              },
                          }
                        : {}),
                    execution_generation: 7,
                    material_kind: "work",
                    workflow_stage: "ready",
                    checklist_progress: { total: 0, completed: 0 },
                    reasons: [],
                    state_inconsistency: [],
                },
            },
            ...(reviewEvidence && config.params?.sections?.includes("execution_receipts") && config.params.sections.includes("checklists")
                ? {
                      checklists: [
                          {
                              uid: "checklist",
                              card_uid: "action-card",
                              title: "Acceptance",
                              order: 0,
                              is_checked: false,
                              checkitems: [
                                  {
                                      uid: "acceptance",
                                      card_uid: "action-card",
                                      checklist_uid: "checklist",
                                      title: reviewCheckitemTitle,
                                      order: 0,
                                      status: "stopped",
                                      is_checked: true,
                                      accumulated_seconds: 0,
                                  },
                              ],
                          },
                      ],
                  }
                : {}),
            whispers_allowed: privateUI,
            agent_execution: config.params?.sections?.includes("agent_execution")
                ? agentAvailable
                    ? {
                          schema_version: 1,
                          start_uid: "start-opaque",
                          request_uid: "request-opaque",
                          app_key: "sample-agent",
                          generation: params.has("old-generation") ? 6 : 7,
                          reported_at: now.toISOString(),
                          evaluated_at: new Date().toISOString(),
                          authorization_expires_at: new Date(Date.now() + 60_000).toISOString(),
                          evidence_kind: "app_attestation",
                          current_authorization: "authorized",
                          process_liveness: "unknown",
                          unexpected_runtime_reference: "never-render-raw-runtime",
                      }
                    : null
                : undefined,
            execution_receipts: config.params?.sections?.includes("execution_receipts")
                ? [
                      {
                          generation: 7,
                          created_at: now.toISOString(),
                          checklist_projection: [],
                          receipt: {
                              status: "success",
                              summary: "Preserved execution receipt",
                              artifacts: [{ type: "pull_request", url: "https://example.invalid/pull/7" }],
                              checklist_evidence: [],
                          },
                      },
                  ]
                : undefined,
        };
    else if (url.endsWith("/signals/resources"))
        result = { items: [{ uid: "resource", connection_uid: "connection", name: "example/repository" }], next_cursor: null };
    else if (url.includes("/settings/") && url.endsWith("/signals"))
        result = { items: [{ signal_uid: "signal", external_id: "55", commit_sha: "a".repeat(40), outcome: "success" }], next_cursor: null };
    else if (url.endsWith("/signals"))
        result = {
            source_change_seq: 7,
            bindings: linked ? [{ binding_uid: "binding", revision }] : [],
            items: linked
                ? [{ binding_uid: "binding", revision, state: "passed", resource_uid: "resource", external_id: "55", commit_sha: "a".repeat(40) }]
                : [],
        };
    else if (url.endsWith("/resource-context"))
        result = { items: [{ resource_uid: "resource", connection_uid: "connection", app_key: "sample", name: "Example issue" }], next_cursor: null };
    else if (url.endsWith("/resource-selections"))
        result = { items: [{ app_key: "sample", connection_uid: "connection", revision, resource_uids: selected }], next_cursor: null };
    else if (url.endsWith("/resources")) result = { revision, resource_uids: selected };
    else if (url.endsWith("/interactions"))
        result = {
            card_revision: 7,
            next_cursor: null,
            items: [
                {
                    interaction_uid: "request",
                    revision: answered ? 2 : 1,
                    state: answered ? "answered" : "pending",
                    source: { app_key: "sample", connection_uid: "connection" },
                    response: answered ? { values: { approval: { choice_id: "approve" } }, actor_uid: user.uid, response_uid: "response" } : null,
                    request: {
                        kind: "approval",
                        prompt: { en: "Approve pending change" },
                        expires_at: new Date(Date.now() + 3600000).toISOString(),
                        execution: { request_uid: "runtime", generation: 7 },
                        presentation: { type: "card_action" },
                        questions: [
                            {
                                id: "approval",
                                prompt: { en: "Approval" },
                                type: "single_choice",
                                choices: [{ id: "approve", label: { en: "Approve" } }],
                            },
                        ],
                    },
                },
            ],
        };
    else if (url.endsWith("/executions"))
        result = { items: [{ request_uid: "runtime", app_key: "sample", generation: 7, state: runtimeState }], next_cursor: null };
    return { config, data: result, status: 200, statusText: "OK", headers: {} };
};
function RelationshipSelection() {
    const { selectCardViewType, setCardSelection, selectedRelationshipUIDs, saveCardSelection } = useBoardController();
    if (!selectCardViewType) return null;
    const selected = selectedRelationshipUIDs.find(([uid]) => uid === "action-other")?.[1];
    return (
        <div className="fixed left-2 top-2 z-[9999] bg-background">
            <RelationshipTypePicker
                types={GlobalRelationshipType.Model.getModels(() => true)}
                selectedUid={selected}
                isParent={selectCardViewType === "parents"}
                onSelect={(uid) => setCardSelection("action-other", selected === uid ? undefined : uid)}
            />
            <button onClick={saveCardSelection}>Save selection</button>
        </div>
    );
}
function Fixture() {
    const ref = useRef<HTMLDivElement>(null);
    const [cardUID, setCardUID] = useState("action-card");
    return (
        <>
            <button onClick={() => setCardUID("action-other")}>Switch identity</button>
            <Dialog.Root open modal={false}>
                <Dialog.Content
                    ref={ref}
                    withCloseButton={false}
                    disableMotionAnimation
                    nonModalOverlay
                    className="flex h-[calc(100dvh-80px)] w-[calc(100vw-24px)] max-w-5xl flex-col overflow-hidden p-0"
                >
                    <BoardCardSectionSaveProvider>
                        <BoardCard projectUID="action-project" cardUID={cardUID} currentUser={user} viewportRef={ref} />
                    </BoardCardSectionSaveProvider>
                </Dialog.Content>
            </Dialog.Root>
        </>
    );
}
await i18n.changeLanguage(new URLSearchParams(location.search).get("locale") ?? "en-US");
createRoot(document.getElementById("root")!).render(
    <Suspense>
        <MemoryRouter>
            <QueryClientProvider client={new QueryClient()}>
                <DndProvider backend={HTML5Backend}>
                    {relationshipUI ? (
                        <BoardController projectUID="action-project">
                            <RelationshipSelection />
                            <Fixture />
                            <Toast.Area />
                        </BoardController>
                    ) : (
                        <Fixture />
                    )}
                </DndProvider>
            </QueryClientProvider>
        </MemoryRouter>
    </Suspense>
);
