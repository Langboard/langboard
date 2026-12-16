import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { requestEnv } from "../../../core/helpers/RequestEnv.ts";

function load(name, dependencies) {
    const exports = {};
    const source = readFileSync(new URL(`./${name}.ts`, import.meta.url), "utf8");
    const javascript = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
    runInNewContext(javascript, { exports, require: (id) => dependencies[id] });
    return exports;
}

for (const infinite of [true, false]) {
    test(`${infinite ? "infinite" : "paginated"} list refresh restores the cursor on failure and the limit after success`, async () => {
        const requests = [];
        const counts = [];
        const records = [];
        const original = new Date(0);
        const lastCurrentDateRef = { current: original };
        let page = 2;
        let fail = true;
        const dependencies = {
            react: {
                useCallback: (fn) => fn,
                useRef: (current) => ({ current }),
                useState: () => [11, (count) => counts.push(count)],
            },
            "@/controllers/api/shared/utils": { getListRequestData: () => [{ fromArray: (values) => records.push(...values) }, "/list"] },
            "@/core/helpers/QueryMutation": { useQueryMutation: () => ({ mutate: (_, fetch) => ({ fetch }) }) },
            "@/core/helpers/Api": {
                requestEnv,
                api: {
                    get: async (_, { params, env }) => {
                        assert.equal(env.interceptToast, true);
                        assert.equal(params.assignee_uid, "reader");
                        requests.push(params);
                        if (params.only_count) return { data: { count_new_records: 11 } };
                        if (fail) throw new Error("offline");
                        return { data: { records: ["item"] } };
                    },
                },
            },
        };
        dependencies["./useListRefresh"] = load("useListRefresh", dependencies);
        const useList = load(infinite ? "useGetInfiniteRefreshableList" : "useGetPaginatedList", dependencies).default;
        const list = useList(
            { form: { assignee_uid: "reader" }, limit: 5, lastCurrentDateRef, setPage: (update) => (page = update(page)), setIsLastPage: () => {} },
            { interceptToast: true }
        );
        await list.checkOutdated(original);
        assert.equal(requests[0].refer_time, original);
        assert.deepEqual(counts, [11]);
        await assert.rejects(list.refresh(), /offline/);
        assert.equal(lastCurrentDateRef.current, original);
        assert.equal(page, 2);
        fail = false;
        await list.refresh();
        assert.notEqual(lastCurrentDateRef.current, original);
        assert.equal(page, infinite ? 5 : 2);
        assert.deepEqual(counts, [11, 0]);
        assert.deepEqual(records, ["item"]);
        await list.fetch({ page: 2 });
        assert.deepEqual(
            requests.map((r) => r.limit),
            [1, 11, 11, 5]
        );
        assert.deepEqual(
            requests.map((r) => r.page),
            infinite ? [1, 1, 1, 3] : [1, undefined, undefined, undefined]
        );
    });
}
