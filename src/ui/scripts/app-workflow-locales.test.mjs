import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { URL } from "node:url";
import { createInstance } from "i18next";

const source = readFileSync(new URL("../src/pages/BoardPage/components/apps/AppPanelWorkflowGate.tsx", import.meta.url), "utf8");
const keys = [...source.matchAll(/\bt\("((?:project|common)\.[^"]+)"/g)].map((match) => match[1]);

for (const locale of ["en-US", "ko-KR", "ja-JP", "zh-CN"]) {
    test(`workflow mapping controls and notifications interpolate in ${locale} without fallback`, async () => {
        const load = (name) => JSON.parse(readFileSync(new URL(`../src/assets/locales/${locale}/${name}.json`, import.meta.url), "utf8"));
        const i18n = createInstance();
        await i18n.init({
            lng: locale,
            fallbackLng: false,
            resources: { [locale]: { translation: { project: load("project"), common: load("common") } } },
        });
        assert.ok(keys.includes("project.settings.Choose stage column"));
        assert.ok(keys.includes("project.settings.Stage column linked"));
        for (const key of keys) {
            assert.ok(i18n.exists(key), key);
            const label = i18n.t(key, { name: "Inbox42", stage: "Review01", total: 13 });
            assert.doesNotMatch(label, /{{/);
            if (key.endsWith("Missing stage count")) assert.match(label, /13/);
            if (key.endsWith("Choose stage column") || key.endsWith("Stage column linked")) assert.match(label, /Review01/);
            if (key.endsWith("Created stage column") || key.endsWith("Stage column linked")) assert.match(label, /Inbox42/);
        }
    });
}
