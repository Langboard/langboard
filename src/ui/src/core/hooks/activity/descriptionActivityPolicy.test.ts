import assert from "node:assert/strict";
import test from "node:test";
import {
    extractActivityDescriptionContent,
    resolveActivityChannelKey,
    resolveDescriptionRestoreTarget,
} from "./descriptionActivityPolicy.ts";

test("resolveActivityChannelKey maps known channels and ignores unknown values", () => {
    assert.equal(resolveActivityChannelKey("human_ui"), "activity.channel.human_ui");
    assert.equal(resolveActivityChannelKey("mcp"), "activity.channel.mcp");
    assert.equal(resolveActivityChannelKey("api"), "activity.channel.api");
    assert.equal(resolveActivityChannelKey("bot"), "activity.channel.bot");
    assert.equal(resolveActivityChannelKey(undefined), null);
    assert.equal(resolveActivityChannelKey(""), null);
    assert.equal(resolveActivityChannelKey("unknown"), null);
});

test("extractActivityDescriptionContent supports both editor payloads and plain strings", () => {
    assert.equal(extractActivityDescriptionContent("plain body"), "plain body");
    assert.equal(extractActivityDescriptionContent({ type: "editor", content: "rich body" }), "rich body");
    assert.equal(extractActivityDescriptionContent({ type: "editor", content: "" }), "");
    assert.equal(extractActivityDescriptionContent(null), null);
    assert.equal(extractActivityDescriptionContent({}), null);
});

test("resolveDescriptionRestoreTarget enforces identity, deletion, permission, and current state checks", () => {
    const baseInput = {
        projectUID: "proj-1",
        cardUID: "card-1",
        isProjectDeleted: false,
        isCardDeleted: false,
        beforeValue: { type: "editor", content: "earlier version" },
        cardModel: {
            archived_at: undefined,
            source_type: undefined,
            linked_resource: undefined,
            description: { content: "latest version" },
            current_auth_role_actions: ["card_update"],
        },
        projectRoleActions: [] as string[],
    };

    assert.deepEqual(resolveDescriptionRestoreTarget(baseInput), {
        projectUID: "proj-1",
        cardUID: "card-1",
        beforeContent: "earlier version",
        currentDescription: "latest version",
    });

    assert.equal(resolveDescriptionRestoreTarget({ ...baseInput, projectUID: undefined }), null);
    assert.equal(resolveDescriptionRestoreTarget({ ...baseInput, cardUID: undefined }), null);
    assert.equal(resolveDescriptionRestoreTarget({ ...baseInput, isProjectDeleted: true }), null);
    assert.equal(resolveDescriptionRestoreTarget({ ...baseInput, isCardDeleted: true }), null);
    assert.equal(resolveDescriptionRestoreTarget({ ...baseInput, beforeValue: null }), null);
    assert.equal(resolveDescriptionRestoreTarget({ ...baseInput, beforeValue: undefined }), null);
    assert.equal(resolveDescriptionRestoreTarget({ ...baseInput, cardModel: null }), null);
    assert.equal(
        resolveDescriptionRestoreTarget({
            ...baseInput,
            cardModel: { ...baseInput.cardModel, archived_at: new Date() },
        }),
        null
    );
    assert.equal(
        resolveDescriptionRestoreTarget({
            ...baseInput,
            cardModel: { ...baseInput.cardModel, source_type: "project_wiki" },
        }),
        null
    );
    assert.equal(
        resolveDescriptionRestoreTarget({
            ...baseInput,
            cardModel: { ...baseInput.cardModel, description: { content: "earlier version" } },
        }),
        null
    );
    assert.equal(
        resolveDescriptionRestoreTarget({
            ...baseInput,
            cardModel: { ...baseInput.cardModel, current_auth_role_actions: ["read"] },
            projectRoleActions: ["*"],
        }),
        null
    );
    assert.deepEqual(
        resolveDescriptionRestoreTarget({
            ...baseInput,
            cardModel: { ...baseInput.cardModel, current_auth_role_actions: undefined },
            projectRoleActions: ["card_update"],
        }),
        {
            projectUID: "proj-1",
            cardUID: "card-1",
            beforeContent: "earlier version",
            currentDescription: "latest version",
        }
    );
    assert.deepEqual(
        resolveDescriptionRestoreTarget({
            ...baseInput,
            beforeValue: "plain earlier",
            cardModel: { ...baseInput.cardModel, current_auth_role_actions: ["*"] },
        }),
        {
            projectUID: "proj-1",
            cardUID: "card-1",
            beforeContent: "plain earlier",
            currentDescription: "latest version",
        }
    );
});
