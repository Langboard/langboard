import { expect, test } from "@playwright/test";
import type { Page } from "@playwright/test";
const titles = ["Signal evidence", "App resources", "App requests", "App execution"];
async function fixture(page: Page, query = "") {
    await page.route("**/card-action-surfaces-test.html*", (route) =>
        route.fulfill({
            contentType: "text/html",
            body: `<!doctype html>
        <html><head><meta name="viewport" content="width=device-width, initial-scale=1" /></head><body><div id="root"></div>
        <script type="module">import RefreshRuntime from "/@react-refresh"; RefreshRuntime.injectIntoGlobalHook(window);
        window.$RefreshReg$ = () => {}; window.$RefreshSig$ = () => (type) => type; window.__vite_plugin_react_preamble_installed__ = true;</script>
        <script type="module" src="/src/pages/BoardPage/components/card/card-action-surfaces.fixture.tsx"></script></body></html>`,
        })
    );
    await page.goto(`/card-action-surfaces-test.html${query}`);
    await expect(page.getByRole("region", { name: "Native action card", exact: true })).toBeVisible();
}
for (const [width, body] of [
    [390, false],
    [1440, true],
] as const)
    test(`restore the last deleted attachment on a card with no active files at ${width}`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
        await fixture(page, body ? "?deleted-attachment&with-body" : "?deleted-attachment");
        const section = page.locator('[data-card-outline-section="attachments"]');
        const deleted = section.getByRole("button", { name: /Deleted files/ });
        await deleted.click();
        await expect(section.getByTitle("last-file.txt")).toBeVisible();
        await section.getByRole("button", { name: "Restore", exact: true }).click();
        await expect(deleted).toHaveCount(0);
        await expect(section.getByText("last-file.txt", { exact: true })).toBeVisible();
        await page
            .getByRole("button", { name: "Switch identity", exact: true, includeHidden: true })
            .evaluate((button) => (button as HTMLButtonElement).click());
        await expect
            .poll(() =>
                page.evaluate(() =>
                    (window as unknown as { managerCalls: { url: string }[] }).managerCalls.some((call) =>
                        call.url.endsWith("/card/action-other/attachments/deleted")
                    )
                )
            )
            .toBe(true);
        await expect(section).toHaveCount(0);
    });

async function managerCalls(page: Page) {
    return page.evaluate(() =>
        (window as unknown as { managerCalls: { url: string; method: string; data: unknown }[] }).managerCalls.filter((call) =>
            /\/signals|\/apps\/(resource|connections|interactions|executions)/.test(call.url)
        )
    );
}
async function actions(page: Page) {
    await page.getByRole("button", { name: "Actions", exact: true }).click();
}
async function close(page: Page, title: string) {
    await page.getByRole("dialog", { name: title, exact: true }).getByRole("button", { name: "Close", exact: true }).click();
}
for (const width of [390, 1440])
    test(`native managers only enter through Actions at ${width}`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
        await fixture(page);
        await expect(page.getByRole("tablist")).toHaveCount(0);
        await expect(page.getByText("Past execution summaries", { exact: true })).toHaveCount(0);
        for (const title of titles) await expect(page.getByRole("button", { name: title, exact: true })).toHaveCount(0);
        expect(await managerCalls(page)).toEqual([]);
        await actions(page);
        for (const title of titles) await expect(page.getByRole("button", { name: title, exact: true })).toBeVisible();
        expect(await managerCalls(page)).toEqual([]);
        for (const title of titles) {
            await page.getByRole("button", { name: title, exact: true }).click();
            const dialog = page.getByRole("dialog", { name: title, exact: true });
            await expect(dialog).toBeVisible();
            if (title === "Signal evidence") {
                const hint = "Evidence does not approve or close this card.";
                await expect(dialog.getByText(hint, { exact: true })).toHaveCount(1);
                await expect(dialog.getByText(hint, { exact: true })).toBeVisible();
                await expect(dialog).toHaveAccessibleDescription(hint);
                await expect(dialog.getByText("Passed · #55")).toBeVisible();
            } else if (title === "App resources") await expect(dialog.getByRole("combobox")).toBeEnabled();
            else if (title === "App requests") await expect(dialog.getByRole("radio", { name: "Approve", exact: true })).toBeVisible();
            else await expect(dialog.getByText("Permit issued", { exact: true })).toBeVisible();
            await expect
                .poll(() => dialog.evaluate((node) => getComputedStyle(node.parentElement!).transform))
                .toMatch(/^(none|matrix\(1, 0, 0, 1, 0, 0\))$/);
            await expect(dialog.getByRole("button", { name: title, exact: true })).toHaveCount(0);
            await page.screenshot({ path: `test-results/card-action-surfaces/${width}-${title.replaceAll(" ", "-")}.png` });
            await close(page, title);
            await expect(page.getByRole("dialog", { name: title, exact: true })).toHaveCount(0);
        }
        await page.getByRole("button", { name: "App resources", exact: true }).click();
        await page.getByRole("combobox").selectOption("connection");
        await expect(page.getByRole("checkbox", { name: "Example issue" })).toBeChecked();
        await page.getByRole("button", { name: "Clear selection", exact: true }).click();
        await page.getByRole("button", { name: "Save", exact: true }).click();
        await expect(page.getByText("Selected resources: 0/20")).toBeVisible();
        await close(page, "App resources");
        await page.getByRole("button", { name: "App resources", exact: true }).click();
        await page.getByRole("combobox").selectOption("connection");
        await expect(page.getByRole("checkbox", { name: "Example issue" })).not.toBeChecked();
        await page.getByRole("checkbox", { name: "Example issue" }).check();
        await page.getByRole("button", { name: "Save", exact: true }).click();
        await expect(page.getByText("Selected resources: 1/20")).toBeVisible();
        await close(page, "App resources");
        await page.getByRole("button", { name: "Signal evidence", exact: true }).click();
        await page.getByRole("button", { name: "Unlink", exact: true }).click();
        await expect(page.getByText("No linked evidence")).toBeVisible();
        await page.getByRole("button", { name: "Link a check", exact: true }).click();
        await page.getByRole("combobox", { name: "Repository" }).selectOption("resource");
        await page.getByRole("button", { name: "#55" }).click();
        await expect(page.getByText("Passed · #55")).toBeVisible();
        await close(page, "Signal evidence");
        await page.getByRole("button", { name: "App requests", exact: true }).click();
        await page.getByRole("radio", { name: "Approve", exact: true }).check();
        await page.getByRole("button", { name: "Submit response" }).click();
        await expect(page.getByText("Answered", { exact: true })).toBeVisible();
        await close(page, "App requests");
        await page.getByRole("button", { name: "App execution", exact: true }).click();
        await page.getByRole("button", { name: "Request stop", exact: true }).click();
        await page.getByRole("button", { name: "Request stop", exact: true }).last().click();
        await expect(page.getByText("Stop requested — awaiting runtime termination", { exact: true })).toBeVisible();
        await close(page, "App execution");
        const writes = (await managerCalls(page)).filter((call) => call.method !== "get");
        expect(writes.some((call) => call.url.endsWith("/responses"))).toBe(true);
        expect(writes.find((call) => call.url.endsWith("/stop"))?.data).toEqual({ generation: 7 });
        expect(writes.find((call) => call.url.endsWith("/unlink"))?.data).toEqual({ expected_revision: 5 });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    });
test("readonly managers preserve visibility and mutation gates", async ({ page }) => {
    await fixture(page, "?readonly");
    await actions(page);
    await expect(page.getByRole("button", { name: "App resources", exact: true })).toHaveCount(0);
    await page.getByRole("button", { name: "Signal evidence", exact: true }).click();
    await expect(page.getByText("Passed · #55")).toBeVisible();
    await expect(page.getByRole("button", { name: "Unlink", exact: true })).toHaveCount(0);
    await close(page, "Signal evidence");
    await page.getByRole("button", { name: "App requests", exact: true }).click();
    await expect(page.getByRole("radio", { name: "Approve", exact: true })).toBeDisabled();
    await close(page, "App requests");
    await page.getByRole("button", { name: "App execution", exact: true }).click();
    const execution = page.getByRole("dialog", { name: "App execution" });
    const help = execution.getByText("10 requests per page.", { exact: false });
    await expect(help).toHaveCount(1);
    await expect(execution).toHaveAccessibleDescription(/10 requests per page/);
    await expect(page.getByRole("button", { name: "Request stop", exact: true })).toBeDisabled();
    expect((await managerCalls(page)).filter((call) => call.method !== "get")).toEqual([]);
});
test("manager failure recovers and identity switch closes manager", async ({ page }) => {
    await fixture(page, "?error");
    await actions(page);
    await page.getByRole("button", { name: "Signal evidence", exact: true }).click();
    await page.getByRole("button", { name: "Unlink", exact: true }).click();
    await expect(page.getByRole("alert")).toBeVisible();
    await close(page, "Signal evidence");
    await page.getByRole("button", { name: "Signal evidence", exact: true }).click();
    await expect(page.getByText("Passed · #55")).toBeVisible();
    await page
        .getByRole("button", { name: "Switch identity", exact: true, includeHidden: true })
        .evaluate((button) => (button as HTMLButtonElement).click());
    await expect(page.getByRole("dialog", { name: "Signal evidence", exact: true })).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Native action card", exact: true })).toBeVisible();
});

for (const width of [390, 1440])
    test(`card context is lazy and only accessible through Actions at ${width}`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
        await fixture(page);
        await expect(page.getByRole("tablist")).toHaveCount(0);
        await expect(page.getByText("Past execution summaries", { exact: true })).toHaveCount(0);
        const receiptReads = () =>
            page.evaluate(
                () =>
                    (window as unknown as { managerCalls: { sections?: string }[] }).managerCalls.filter((call) =>
                        call.sections?.includes("execution_receipts")
                    ).length
            );
        expect(await receiptReads()).toBe(0);
        await actions(page);
        expect(await receiptReads()).toBe(0);
        for (const title of ["Execution", "Review", "History"]) {
            await page.getByRole("button", { name: title, exact: true }).click();
            const dialog = page.getByRole("dialog", { name: title, exact: true });
            await expect(dialog).toBeVisible();
            await expect(dialog.getByRole("status")).toBeVisible();
            if (title === "History") {
                await expect(dialog.getByText("Preserved execution receipt", { exact: true })).toBeVisible();
                await expect(dialog.getByRole("link", { name: "Pull request: https://example.invalid/pull/7" })).toHaveAttribute(
                    "href",
                    "https://example.invalid/pull/7"
                );
                const timestamp = dialog.locator("time");
                const formatted = await timestamp.evaluate((element) =>
                    new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" }).format(
                        new Date((element as HTMLTimeElement).dateTime)
                    )
                );
                await expect(timestamp).toHaveText(formatted);
            }
            await close(page, title);
            await expect(page.getByRole("region", { name: "Native action card", exact: true })).toBeVisible();
        }
        expect(await receiptReads()).toBeGreaterThan(0);
        await expect(page.getByText("Preserved execution receipt", { exact: true })).toHaveCount(0);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    });

test("review shows checklist titles for evidence and required conditions", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await fixture(page, "?review-evidence");
    await actions(page);
    await page.getByRole("button", { name: "Review", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Review", exact: true });
    await expect(dialog).toContainText("Run smoke <QA> & verify {{target}}: source-test.log");
    await expect(dialog.getByText("Run smoke <QA> & verify {{target}}: Evidence recorded", { exact: true })).toBeVisible();
    await expect(dialog.getByText("missing-item: Unknown", { exact: true })).toBeVisible();
    await expect(dialog.getByText(/^acceptance:/)).toHaveCount(0);
});

for (const [locale, actionsLabel, historyLabel, pullRequestPrefix] of [
    ["ko-KR", "작업", "기록", "풀 리퀘스트: "],
    ["ja-JP", "操作", "履歴", "プルリクエスト："],
    ["zh-CN", "操作", "历史", "拉取请求："],
]) {
    test(`history formats execution receipts in ${locale}`, async ({ page }) => {
        await page.setViewportSize({ width: 390, height: 844 });
        await fixture(page, `?locale=${locale}`);
        await page.getByRole("button", { name: actionsLabel, exact: true }).click();
        await page.getByRole("button", { name: historyLabel, exact: true }).click();
        const dialog = page.getByRole("dialog", { name: historyLabel, exact: true });
        await expect(dialog.getByRole("link", { name: `${pullRequestPrefix}https://example.invalid/pull/7` })).toBeVisible();
        const timestamp = dialog.locator("time");
        const formatted = await timestamp.evaluate(
            (element, language) =>
                new Intl.DateTimeFormat(language, { dateStyle: "medium", timeStyle: "short" }).format(
                    new Date((element as HTMLTimeElement).dateTime)
                ),
            locale
        );
        await expect(timestamp).toHaveText(formatted);
    });
}

for (const width of [320, 390])
    test(`agent identity is on demand and distinguishes attestation from liveness at ${width}`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
        await fixture(page);
        const agentReads = () =>
            page.evaluate(
                () =>
                    (window as unknown as { managerCalls: { sections?: string }[] }).managerCalls.filter((call) =>
                        call.sections?.includes("agent_execution")
                    ).length
            );
        expect(await agentReads()).toBe(0);
        await actions(page);
        expect(await agentReads()).toBe(0);
        for (const title of ["Review", "History"]) {
            await page.getByRole("button", { name: title, exact: true }).click();
            await expect(page.getByRole("dialog", { name: title, exact: true })).toBeVisible();
            expect(await agentReads()).toBe(0);
            await close(page, title);
        }
        await page.getByRole("button", { name: "Execution", exact: true }).click();
        const dialog = page.getByRole("dialog", { name: "Execution", exact: true });
        const agent = dialog.getByRole("region", { name: "Agent lifecycle", exact: true });
        await expect(agent).toContainText("App-reported start: sample-agent");
        await expect(agent).toContainText("start-opaque");
        await expect(agent).toContainText("Authorized at last check");
        await expect(agent).toContainText("Process liveness: Unknown");
        await expect(dialog.getByText("never-render-raw-runtime")).toHaveCount(0);
        expect(await agentReads()).toBe(1);
        await expect(dialog.locator("..")).toHaveCSS("opacity", "1");
        await page.screenshot({ path: `/private/tmp/langboard-agent-execution-${width}.png`, animations: "disabled" });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        await page.evaluate(() => (window as unknown as { revokeAgentReport: () => void }).revokeAgentReport());
        await dialog.getByRole("button", { name: "Refresh execution", exact: true }).click();
        await expect(dialog.getByText("Agent lifecycle: Loading...", { exact: true })).toBeVisible();
        await expect(agent).toHaveCount(0);
        await page.evaluate(() => (window as unknown as { releaseAgentReport: () => void }).releaseAgentReport());
        await expect(dialog.getByText("Agent lifecycle: Unknown", { exact: true })).toBeVisible();
        await expect(dialog.getByRole("button", { name: "Refresh execution", exact: true })).toBeEnabled();
        await expect(agent).toHaveCount(0);
        expect(await agentReads()).toBe(2);
        await close(page, "Execution");
    });

for (const query of ["?no-agent", "?old-generation", "?private"])
    test(`missing, old or private agent evidence stays unknown ${query}`, async ({ page }) => {
        await fixture(page, query);
        await actions(page);
        await page.getByRole("button", { name: "Execution", exact: true }).click();
        const dialog = page.getByRole("dialog", { name: "Execution", exact: true });
        await expect(dialog.getByText("Agent lifecycle: Unknown", { exact: true })).toBeVisible();
        await expect(dialog.getByText("sample-agent")).toHaveCount(0);
    });

test("agent authorization snapshot disappears at expiry without renewed requests", async ({ page }) => {
    await page.clock.install();
    await fixture(page);
    await actions(page);
    await page.getByRole("button", { name: "Execution", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Execution", exact: true });
    await expect(dialog.getByRole("region", { name: "Agent lifecycle", exact: true })).toBeVisible();
    await page.clock.fastForward(61_000);
    await expect(dialog.getByText("Agent lifecycle: Unknown", { exact: true })).toBeVisible();
    await expect(dialog.getByText("sample-agent")).toHaveCount(0);
    const requests = await page.evaluate(
        () =>
            (window as unknown as { managerCalls: { sections?: string }[] }).managerCalls.filter((call) => call.sections?.includes("agent_execution"))
                .length
    );
    expect(requests).toBe(1);
});

type PrivateUIWindow = Window & {
    privateUI: {
        classifyColleague: (value: string) => void;
        setMembers: (value: string) => void;
        setVisibility: (value: string) => void;
        snapshot: () => { visibility: string };
    };
    managerCalls: { method: string; url: string }[];
};
async function privateUIFixture(page: Page) {
    await page.route("**/private-ui-wave6.html*", (route) =>
        route.fulfill({
            contentType: "text/html",
            body: `<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1" /></head>
                <body><div id="root"></div><script type="module">
                import RefreshRuntime from "/@react-refresh";
                RefreshRuntime.injectIntoGlobalHook(window);
                window.$RefreshReg$=()=>{}; window.$RefreshSig$=()=>type=>type;
                window.__vite_plugin_react_preamble_installed__=true;</script>
                <script type="module" src="/src/pages/BoardPage/components/card/card-action-surfaces.fixture.tsx"></script>
                </body></html>`,
        })
    );
    await page.goto("/private-ui-wave6.html?private-ui");
    await expect(page.getByRole("region", { name: "Native action card", exact: true })).toBeVisible();
    await expect(page.getByText("Native private card body", { exact: true })).toBeVisible();
}
async function privateUITransition(page: Page, method: "setMembers" | "setVisibility" | "classifyColleague", value: string) {
    await page.evaluate(({ method, value }) => (window as unknown as PrivateUIWindow).privateUI[method](value), { method, value });
}
for (const width of [390, 1440]) {
    test(`native detail privacy surface follows retained member classification at ${width}`, async ({ page }) => {
        await page.setViewportSize({ width, height: 1000 });
        await privateUIFixture(page);
        const surface = page.locator("[data-card-surface]");
        await expect(surface).toHaveCount(1);
        await expect(surface).toHaveAttribute("data-card-privacy", "private");
        await privateUITransition(page, "setMembers", "internal");
        await privateUITransition(page, "setVisibility", "INTERNAL");
        await expect(surface).not.toHaveAttribute("data-card-privacy");
        for (const classification of ["external", "internal", "external"]) {
            await privateUITransition(page, "classifyColleague", classification);
            if (classification === "external") await expect(surface).toHaveAttribute("data-card-privacy", "whisper");
            else await expect(surface).not.toHaveAttribute("data-card-privacy");
            expect(await page.evaluate(() => (window as unknown as PrivateUIWindow).privateUI.snapshot())).toEqual({ visibility: "INTERNAL" });
        }
        await privateUITransition(page, "setVisibility", "PRIVATE");
        await privateUITransition(page, "classifyColleague", "internal");
        await expect(surface).toHaveAttribute("data-card-privacy", "private");
        const writes = await page.evaluate(() =>
            (window as unknown as PrivateUIWindow).managerCalls.filter((call) => call.method !== "get" && !call.url.endsWith("/seen"))
        );
        expect(writes).toEqual([]);
    });
}
for (const width of [390, 1440])
    test(`native private controls remain hidden through member changes at ${width}`, async ({ page }) => {
        await page.setViewportSize({ width, height: 1000 });
        await privateUIFixture(page);
        await page.getByRole("button", { name: "Edit", exact: true }).click();
        for (const membership of ["solo", "internal", "external", "solo"]) {
            await privateUITransition(page, "setMembers", membership);
            await expect(page.locator("[data-card-presentation='visibility.private']")).toContainText("🔐Private");
            await expect(page.getByRole("button", { name: "Assign members", exact: true })).toHaveCount(0);
            await expect(page.getByText("Members", { exact: true })).toHaveCount(0);
            await expect(page.getByRole("button", { name: "Change card visibility", exact: true })).toHaveCount(0);
            await expect(page.getByRole("button", { name: "Whispers", exact: true })).toHaveCount(0);
            expect(await page.evaluate(() => (window as unknown as PrivateUIWindow).privateUI.snapshot())).toEqual({ visibility: "PRIVATE" });
        }
        await privateUITransition(page, "setVisibility", "INTERNAL");
        await expect(page.getByText("Members", { exact: true })).toBeVisible();
        await expect(page.getByRole("button", { name: "Whispers", exact: true })).toBeVisible();
        await expect(page.getByRole("button", { name: "Assign members", exact: true })).toBeVisible();
        await expect(page.getByRole("button", { name: "Change card visibility", exact: true })).toBeVisible();
        await privateUITransition(page, "setVisibility", "PRIVATE");
        await expect(page.getByText("Members", { exact: true })).toHaveCount(0);
        await expect(page.getByRole("button", { name: "Assign members", exact: true })).toHaveCount(0);
        await expect(page.getByRole("button", { name: "Change card visibility", exact: true })).toHaveCount(0);
        const writes = await page.evaluate(() =>
            (window as unknown as PrivateUIWindow).managerCalls.filter((c) => c.method !== "get" && !c.url.endsWith("/seen"))
        );
        expect(writes).toEqual([]);
    });

// Uses the real Plate editor and mention popup; network responses remain local fixtures.
test("native new-comment mention popup removes other people on current visibility changes", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 1000 });
    await privateUIFixture(page);
    await privateUITransition(page, "setMembers", "external");
    await page.getByRole("button", { name: "Comments", exact: true }).click();
    await page.getByRole("button", { name: /Add a comment as/ }).click();
    const editor = page.locator("[data-slate-editor='true'][contenteditable='true']").first();
    await expect(editor).toBeVisible();
    await editor.click();
    await page.keyboard.press("End");
    await page.keyboard.type("@");
    await expect(page.getByRole("combobox", { expanded: true })).toBeVisible();
    await expect(page.getByRole("option")).toHaveCount(0);
    await privateUITransition(page, "setVisibility", "INTERNAL");
    await expect(page.getByRole("option").filter({ hasText: "colleague" })).toBeVisible();
    await expect(page.getByRole("option").filter({ hasText: "outsider" })).toBeVisible();
    await privateUITransition(page, "setVisibility", "PRIVATE");
    await expect(page.getByRole("combobox", { expanded: true })).toBeVisible();
    await expect(page.getByRole("option")).toHaveCount(0);
});

async function reviewedVisibilityFixture(page: Page) {
    await page.goto("/src/pages/BoardPage/components/card/BoardCardVisibility.fixture.html");
    await expect(page.getByRole("heading", { name: "Card visibility editor" })).toBeVisible();
}

for (const width of [390, 1440]) {
    test(`reviewed visibility slider requires explicit confirmation at ${width}`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
        await reviewedVisibilityFixture(page);
        const visibility = page.getByRole("button", { name: "Change card visibility", exact: true });
        await expect(visibility).toContainText(/🤫\s*Whisper/);
        await visibility.click();
        await page.getByRole("slider", { name: "Change card visibility", exact: true }).press("Home");
        await expect(page.getByText("Make private", { exact: true })).toBeVisible();
        await expect(page.locator("#request")).toBeEmpty();
        await page.getByRole("button", { name: "Change", exact: true }).click();
        await expect(page.locator("#state")).toHaveText("PRIVATE");
        await expect(visibility).toContainText(/🔐\s*Private/);
        const first = JSON.parse(await page.locator("#request").innerText());
        expect(first).toEqual({
            visibility: "PRIVATE",
            expected_visibility: "INTERNAL",
            confirmed: true,
            expected_updated_at: "2026-11-11T01:00:00.123456Z",
        });
        await page.getByRole("button", { name: "Change card visibility", exact: true }).click();
        await page.getByRole("slider", { name: "Change card visibility", exact: true }).press("End");
        await expect(page.getByText("Make public", { exact: true })).toBeVisible();
        await page.getByRole("button", { name: "Cancel", exact: true }).click();
        await expect(page.locator("#state")).toHaveText("PRIVATE");
        expect(JSON.parse(await page.locator("#request").innerText())).toEqual(first);
    });

    test(`visibility review blocks a changed version without a request at ${width}`, async ({ page }) => {
        await page.setViewportSize({ width, height: 900 });
        await reviewedVisibilityFixture(page);
        await page.getByRole("button", { name: "Change card visibility", exact: true }).click();
        await page.getByRole("slider", { name: "Change card visibility", exact: true }).press("End");
        await page.evaluate(() => (window as unknown as { visibilityFixture: { updateVersion: () => void } }).visibilityFixture.updateVersion());
        await expect(page.getByRole("button", { name: "Change", exact: true })).toBeDisabled();
        await expect(page.getByRole("alert")).toContainText("Reload the card");
        await expect(page.locator("#request")).toBeEmpty();
    });
}

test("visibility choices follow the server grant and failed changes preserve the card", async ({ page }) => {
    await reviewedVisibilityFixture(page);
    await page.evaluate(() =>
        (window as unknown as { visibilityFixture: { removePrivateChoice: () => void } }).visibilityFixture.removePrivateChoice()
    );
    await page.getByRole("button", { name: "Fail requests", exact: true }).click();
    await page.getByRole("button", { name: "Change card visibility", exact: true }).click();
    await expect(page.getByText("Private", { exact: true })).toHaveCount(0);
    await page.getByRole("slider", { name: "Change card visibility", exact: true }).press("End");
    await page.getByRole("button", { name: "Change", exact: true }).click();
    await expect(page.getByRole("alert")).toContainText("Reload the card");
    await expect(page.locator("#state")).toHaveText("INTERNAL");
    await expect(page.locator("#request")).toBeEmpty();
});

test.describe("Japanese execution details", () => {
    test("localizes status labels and preserves the reported execution identity", async ({ page }) => {
        await fixture(page, "?locale=ja-JP");
        await page.getByRole("button", { name: "操作", exact: true }).click();
        await page.getByRole("button", { name: "実行", exact: true }).click();
        const execution = page.getByRole("dialog", { name: "実行", exact: true });
        await expect(execution.getByText("アプリが報告した開始：sample-agent", { exact: true })).toBeVisible();
        await expect(execution.getByText("プロセスの生存状態：不明", { exact: true })).toBeVisible();
    });
});

test("reminder conflict preserves the draft when refreshing the latest revision fails", async ({ page }) => {
    await fixture(page, "?reminder-conflict");
    await actions(page);
    await page.getByRole("button", { name: "Reminders", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Reminders", exact: true });
    const date = dialog.locator('input[type="datetime-local"]');
    const save = dialog.getByRole("button", { name: "Save", exact: true });
    await dialog.getByRole("button", { name: "Edit", exact: true }).click();
    await date.fill("2031-01-02T10:00");
    await save.click();

    const retry = dialog.getByRole("button", { name: "Retry", exact: true });
    await expect(retry).toBeVisible();
    await expect(dialog.getByText(/This reminder changed/)).toBeVisible();
    await expect(date).toHaveValue("2031-01-02T10:00");
    await expect(save).toBeDisabled();
    await expect(dialog.getByRole("button", { name: "Edit", exact: true })).toBeDisabled();
    await expect(dialog.getByRole("button", { name: "Open latest settings" })).toHaveCount(0);

    await retry.click();
    await expect(date).toHaveValue("2031-01-02T10:00");
    await dialog.getByRole("button", { name: "Open latest settings", exact: true }).click();
    await expect(date).toHaveValue("2031-01-03T09:00");
    await date.fill("2031-01-04T11:00");
    await save.click();
    await expect(dialog.getByText(/This reminder changed/)).toHaveCount(0);
    await expect
        .poll(() =>
            page.evaluate(() => {
                const { managerCalls } = window as unknown as {
                    managerCalls: { url: string; method: string; data: { expected_revision: number; schedule: { anchor: string } } }[];
                };
                return managerCalls
                    .filter(({ method, url }) => method === "put" && url.endsWith("/reminders/reminder-fixture"))
                    .map(({ data }) => [data.expected_revision, data.schedule.anchor]);
            })
        )
        .toEqual([
            [1, "2031-01-02T10:00:00.000Z"],
            [2, "2031-01-04T11:00:00.000Z"],
        ]);
});

async function selectRelationship(page: Page, side: "Parent" | "Child", option: string = side) {
    const section = page.getByRole("region", { name: side + " cards", exact: true });
    await section.getByRole("button", { name: "Select cards" }).click();
    await page.getByRole("button", { name: option, exact: true }).click();
    await page.getByRole("button", { name: "Save selection" }).click();
    await expect(section).toBeVisible();
    return section;
}

const relationshipState = (page: Page) => page.evaluate(() => (window as unknown as { relationshipState: () => string[][] }).relationshipState());
const relationshipCalls = (page: Page) =>
    page.evaluate(() =>
        (window as unknown as { managerCalls: { url: string; method: string; data: unknown }[] }).managerCalls.filter((call) =>
            call.url.includes("/relationships")
        )
    );

for (const side of ["Child", "Parent"] as const) {
    test(`existing card relationship from ${side} selection`, async ({ page }) => {
        test.slow(); // Reload the full card fixture and read both endpoints.
        await fixture(page, "?relationships" + (side === "Child" ? "&unloaded" : ""));
        await page.getByRole("button", { name: "Relationships", exact: true }).click();
        const section = await selectRelationship(page, side);
        await expect(section.getByRole("button", { name: side + " > Other card" })).toBeVisible();
        if (side === "Child") await expect(section.getByText("Could not load card")).toBeVisible();
        const edge = {
            parent_ref: side === "Child" ? "action-card" : "action-other",
            child_ref: side === "Child" ? "action-other" : "action-card",
            relationship_type_uid: "contains",
        };
        expect(await relationshipState(page)).toEqual([side === "Child" ? ["older", "saved"] : ["saved"], ["saved"]]);
        // Saving an unchanged selection must not create another edge.
        await section.getByRole("button", { name: "Select cards" }).click();
        await page.getByRole("button", { name: "Save selection" }).click();
        await expect(section).toBeVisible();
        expect(await relationshipCalls(page)).toEqual([
            {
                method: "post",
                url: "/board/action-project/card/action-card/relationships/patch",
                data: { new_cards: [], add_edges: [edge], remove_relationship_uids: [] },
            },
        ]);
        await page.reload();
        await page.getByRole("button", { name: "Relationships", exact: true }).click();
        await expect(section.getByRole("button", { name: side + " > Other card" })).toBeVisible();
        await page.keyboard.press("Escape");
        await page.getByRole("button", { name: "Switch identity", includeHidden: true }).evaluate((button) => (button as HTMLButtonElement).click());
        await expect(page.getByRole("region", { name: "Other card", exact: true })).toBeVisible();
        await page.getByRole("button", { name: "Relationships", exact: true }).click();
        const inverse = side === "Child" ? "Parent" : "Child";
        await expect(
            page.getByRole("region", { name: inverse + " cards" }).getByRole("button", { name: inverse + " > Native action card" })
        ).toBeVisible();
    });
}
test("existing card relationship rejects archive without a write", async ({ page }) => {
    await fixture(page, "?relationships&archived");
    await page.getByRole("button", { name: "Relationships", exact: true }).click();
    await selectRelationship(page, "Child");
    await expect(page.getByText("Archived", { exact: true })).toBeVisible();
    expect(await relationshipCalls(page)).toHaveLength(0);
    expect(await relationshipState(page)).toEqual([[], []]);
});
test("existing card relationship preserves edges on denied blocking cycle", async ({ page }) => {
    await fixture(page, "?relationships&cycle");
    await page.getByRole("button", { name: "Relationships", exact: true }).click();
    const before = await relationshipState(page);
    await selectRelationship(page, "Child", "Dependent");
    await expect(page.getByText("Invalid request.", { exact: true })).toBeVisible();
    expect(await relationshipCalls(page)).toHaveLength(1);
    expect(await relationshipState(page)).toEqual(before);
});

test("existing card relationship still supports removal", async ({ page }) => {
    await fixture(page, "?relationships");
    await page.getByRole("button", { name: "Relationships", exact: true }).click();
    const section = await selectRelationship(page, "Child");
    const target = section.getByRole("button", { name: "Child > Other card" });
    await expect(target).toBeVisible();
    await selectRelationship(page, "Child");
    await expect(target).toHaveCount(0);
    expect((await relationshipCalls(page)).at(-1)).toEqual({
        method: "put",
        url: "/board/action-project/card/action-card/relationships",
        data: { is_parent: false, relationships: [] },
    });
    expect(await relationshipState(page)).toEqual([[], []]);
});
