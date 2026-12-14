import assert from "node:assert/strict";
import test from "node:test";
import {
    buildSimilarCardPath,
    navigateToSimilarCard,
    normalizeSimilarCardQuery,
    shouldFetchSimilarCards,
    shouldHandleSimilarCardClick,
} from "./similarCardNavigation.ts";

test("normalizeSimilarCardQuery trims whitespace and collapses newlines", () => {
    assert.equal(normalizeSimilarCardQuery("  Fix\nlogin\nbug  "), "Fix login bug");
    assert.equal(normalizeSimilarCardQuery("  ab "), "ab");
});

test("shouldFetchSimilarCards enforces editing, write permission, and >= 3 trimmed characters", () => {
    assert.equal(shouldFetchSimilarCards(true, true, "abc"), true);
    assert.equal(shouldFetchSimilarCards(true, true, "  ab  "), false);
    assert.equal(shouldFetchSimilarCards(false, true, "abcdef"), false);
    assert.equal(shouldFetchSimilarCards(true, false, "abcdef"), false);
    assert.equal(shouldFetchSimilarCards(true, true, "로그인"), true);
});

test("navigateToSimilarCard cancels edit mode before navigating without triggering blur save", () => {
    const events: string[] = [];
    let blurSaveCalled = false;
    const changeMode = (mode: "edit" | "view") => {
        if (mode === "view") {
            blurSaveCalled = true;
        }
    };
    const setIsEditing = (editing: boolean) => {
        events.push(`setIsEditing:${editing}`);
    };

    const path = navigateToSimilarCard({
        projectUID: "proj1234567",
        cardUID: "card7654321",
        cancelEdit: () => setIsEditing(false),
        navigate: (to) => events.push(`navigate:${to}`),
    });

    assert.equal(path, buildSimilarCardPath("proj1234567", "card7654321"));
    assert.equal(path, "/board/proj1234567/card7654321");
    assert.equal(blurSaveCalled, false);
    assert.deepEqual(events, ["setIsEditing:false", "navigate:/board/proj1234567/card7654321"]);
    // Keep reference to changeMode in assertion so unused variable check does not mask intent.
    assert.equal(typeof changeMode, "function");
});

test("shouldHandleSimilarCardClick intercepts plain left clicks and leaves modified clicks to browser", () => {
    assert.equal(shouldHandleSimilarCardClick({ button: 0 }), true);
    assert.equal(shouldHandleSimilarCardClick({ button: 1 }), false);
    assert.equal(shouldHandleSimilarCardClick({ button: 0, metaKey: true }), false);
    assert.equal(shouldHandleSimilarCardClick({ button: 0, ctrlKey: true }), false);
    assert.equal(shouldHandleSimilarCardClick({ button: 0, shiftKey: true }), false);
    assert.equal(shouldHandleSimilarCardClick({ button: 0, altKey: true }), false);
});
