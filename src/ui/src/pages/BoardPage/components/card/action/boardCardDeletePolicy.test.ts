import assert from "node:assert/strict";
import test from "node:test";
import {
    canShowCardDeleteAction,
    isArchiveRequiredDeleteConflict,
    isImmediateDisposableDelete,
} from "./boardCardDeletePolicy.ts";

test("canShowCardDeleteAction allows archived cards or disposable unarchived cards for authorized actors", () => {
    assert.equal(
        canShowCardDeleteAction({
            archivedAt: new Date(),
            canDelete: true,
            canDeleteImmediately: false,
            hasRoleDelete: true,
            isAdmin: false,
        }),
        true
    );
    assert.equal(
        canShowCardDeleteAction({
            archivedAt: undefined,
            canDelete: true,
            canDeleteImmediately: true,
            hasRoleDelete: true,
            isAdmin: false,
        }),
        true
    );
    assert.equal(
        canShowCardDeleteAction({
            archivedAt: undefined,
            canDelete: true,
            canDeleteImmediately: true,
            hasRoleDelete: false,
            isAdmin: true,
        }),
        true
    );
});

test("canShowCardDeleteAction hides delete for non-disposable unarchived cards or unauthorized actors", () => {
    assert.equal(
        canShowCardDeleteAction({
            archivedAt: undefined,
            canDelete: true,
            canDeleteImmediately: false,
            hasRoleDelete: true,
            isAdmin: false,
        }),
        false
    );
    assert.equal(
        canShowCardDeleteAction({
            archivedAt: undefined,
            canDelete: false,
            canDeleteImmediately: true,
            hasRoleDelete: true,
            isAdmin: true,
        }),
        false
    );
    assert.equal(
        canShowCardDeleteAction({
            archivedAt: undefined,
            canDelete: true,
            canDeleteImmediately: true,
            hasRoleDelete: false,
            isAdmin: false,
        }),
        false
    );
});

test("isImmediateDisposableDelete distinguishes unarchived vs archived cards", () => {
    assert.equal(isImmediateDisposableDelete(undefined), true);
    assert.equal(isImmediateDisposableDelete(null), true);
    assert.equal(isImmediateDisposableDelete(new Date()), false);
});

test("isArchiveRequiredDeleteConflict matches only 409 CARD_DELETE_ARCHIVE_REQUIRED payloads", () => {
    assert.deepEqual(isArchiveRequiredDeleteConflict(409, { code: "CARD_DELETE_ARCHIVE_REQUIRED", reason: "has_comments" }), {
        matched: true,
        reason: "has_comments",
    });
    assert.deepEqual(isArchiveRequiredDeleteConflict(409, { code: "CARD_DELETE_ARCHIVE_REQUIRED" }), {
        matched: true,
        reason: null,
    });
    assert.deepEqual(isArchiveRequiredDeleteConflict(403, { code: "CARD_DELETE_ARCHIVE_REQUIRED" }), {
        matched: false,
        reason: null,
    });
    assert.deepEqual(isArchiveRequiredDeleteConflict(409, { code: "OTHER" }), {
        matched: false,
        reason: null,
    });
});
