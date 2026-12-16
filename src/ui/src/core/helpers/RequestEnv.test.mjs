import assert from "node:assert/strict";
import test from "node:test";
import { requestEnv } from "./RequestEnv.ts";

test("toast defaults and overrides preserve Axios transport options and secret input handling", () => {
    const existing = Object.freeze({ FormData, secretInput: true, interceptToast: true });
    assert.equal(requestEnv().interceptToast, undefined);
    assert.equal(requestEnv(true).interceptToast, true);
    assert.equal(requestEnv(undefined, existing).interceptToast, true);
    assert.deepEqual(requestEnv(false, existing), { FormData, secretInput: true, interceptToast: false });
    assert.deepEqual(requestEnv(undefined, { noToast: true }), { noToast: true });
});
