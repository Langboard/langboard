import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { URL } from "node:url";
import { createInstance } from "i18next";
import { panelPresets } from "../src/pages/BoardPage/components/apps/nativePanelPresets.ts";

const read = (path) => readFileSync(new URL("../src/" + path, import.meta.url), "utf8");
const source = read("pages/BoardPage/components/apps/NativeAppPanel.tsx");
const keys = [...source.matchAll(/\bt\("(project\.[^"]+)"/g)].map((match) => match[1]);

for (const lang of ["en-US", "ko-KR", "ja-JP", "zh-CN"]) {
    test(`native panel uses ${lang} without fallback and preserves app names and A2UI structure`, async () => {
        const project = JSON.parse(read("assets/locales/" + lang + "/project.json"));
        const i18n = createInstance();
        await i18n.init({
            lng: lang,
            fallbackLng: false,
            resources: { [lang]: { translation: { project } } },
            interpolation: { escapeValue: false },
        });
        const t = (key, options) => {
            assert.ok(i18n.exists(key), key);
            return i18n.t(key, options);
        };
        for (const key of keys) assert.ok(t(key).trim());
        assert.doesNotMatch(source, /[가-힣]/);
        const name = "R&D / 한글";
        const forApp = (key) => panelPresets({ key, name, panel: null }, t);
        const [custom] = forApp("custom");
        assert.ok(custom.title.includes(name));
        assert.ok(custom.description.includes(name));
        const [pr, issue] = forApp("github");
        assert.equal(issue.description, project.nativePanel["Issue description"]);
        for (const [preset, id, prefix] of [
            [pr, "gh-pr-card", "PR"],
            [forApp("glitchtip")[0], "gt-err-card", "Error"],
            [forApp("dokploy")[0], "dk-dep-card", "Deploy"],
        ]) {
            const [start, body, end] = preset.description.split("\n");
            assert.equal(start, "```a2ui");
            assert.equal(end, "```");
            const [{ createSurface }] = JSON.parse(body);
            assert.equal(createSurface.surfaceId, id);
            const texts = createSurface.components.filter((c) => c.component === "Text").map((c) => c.text);
            assert.deepEqual(texts, ["**" + project.nativePanel[prefix + " heading"] + "**", project.nativePanel[prefix + " caption"]]);
        }
    });
}
