import { test, expect } from "@playwright/test";
const path = "/src/pages/BoardPage/components/settings/AppWorkflow.fixture.html";
for (const width of [1440, 390]) {
    test(`resolved stage can reuse a legacy column explicitly at ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 850 });
        await page.goto(`${path}?legacyclosed`);
        await expect(page.getByRole("combobox").first()).toHaveValue("one");
        await expect(page.getByRole("combobox", { name: "Existing column for stage" })).toHaveCount(0);
        expect(await page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites)).toEqual([]);
        await page.getByRole("button", { name: "Manage stage columns", exact: true }).click();
        await page.getByRole("combobox", { name: "Existing column for stage" }).selectOption("legacy");
        await expect(page.getByRole("button", { name: "Create column with stage" })).toHaveCount(0);
        if (width === 390) await page.screenshot({ path: test.info().outputPath("resolved-existing-column-390.png"), fullPage: true });
        await page.getByRole("button", { name: "Assign stage to column", exact: true }).click();
        await expect.poll(() => page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites.length)).toBe(1);
        await expect(page.getByRole("combobox").first().getByRole("option", { name: "완료", exact: true })).toHaveCount(1);
        await expect(page.getByRole("combobox").first()).toHaveValue("one");
        await page.getByRole("combobox").first().selectOption("legacy");
        await page.getByRole("button", { name: "Save workflow mapping", exact: true }).click();
        await expect.poll(() => page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites.length)).toBe(2);
        await expect(page.getByRole("combobox").first()).toHaveValue("legacy");
        expect(await page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites)).toEqual([
            { workflow_stage: "closed", expected_workflow_stage: null, url: "/board/fixture/column/legacy/workflow-stage" },
            {
                binding_uid: "binding",
                workflow_mapping: { closed: "legacy" },
                expected_revision: "a".repeat(64),
                enable_transitions: false,
                url: "/board/fixture/settings/apps/github/workflow",
            },
        ]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    });
}
test("refresh updates the selected label even when the board model has the previous column name", async ({ page }) => {
    await page.goto(`${path}?staleColumn`);
    const selected = page.getByRole("combobox", { name: "In progress · Required", exact: true });
    await expect(selected.locator("option:checked")).toHaveText("Doing");
    await page.getByRole("button", { name: "Retry", exact: true }).click();
    await expect(selected.locator("option:checked")).toHaveText("Renamed Doing");
    await expect(selected).toHaveValue("one");
});

test("a denied workflow refresh prevents saving cached mapping until readback succeeds", async ({ page }) => {
    await page.goto(`${path}?workflowDenied`);
    const save = page.getByRole("button", { name: "Save workflow mapping", exact: true });
    const retry = page.getByRole("button", { name: "Retry", exact: true });
    await expect(save).toBeEnabled();
    await retry.click();
    await expect(page.getByRole("alert")).toHaveText("Workflow settings unavailable");
    await expect(page.getByRole("combobox")).toHaveCount(0);
    await expect(save).toBeDisabled();
    expect(await page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites)).toEqual([]);
    await retry.click();
    await expect(save).toBeEnabled();
    await expect(page.getByRole("combobox").first()).toHaveValue("one");
});

test("the app overview surfaces a saved mapping that requires attention", async ({ page }) => {
    await page.goto(`${path}?store&enabled&invalid`);
    const app = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "GitHub", exact: true }) });
    await expect(app.getByText("Needs attention", { exact: true })).toBeVisible();
    const unconfigured = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "GlitchTip", exact: true }) });
    await expect(unconfigured.getByText("Needs attention", { exact: true })).toHaveCount(0);
    await app.getByRole("button", { name: "Manage App", exact: true }).click();
    await app.getByRole("button", { name: "Workflow", exact: true }).click();
    await app.getByRole("button", { name: "Configure workflow", exact: true }).click();
    await app.getByRole("combobox", { name: "Existing column for stage", exact: true }).selectOption("two");
    await app.getByRole("button", { name: "Assign stage to column", exact: true }).click();
    const destination = app.getByRole("combobox", { name: "In progress · Required", exact: true });
    await expect(destination.locator("option[value=two]")).toHaveCount(1);
    await destination.selectOption("two");
    await app.getByRole("button", { name: "Save workflow mapping", exact: true }).click();
    await app.getByRole("button", { name: "Back to App Store", exact: true }).click();
    await page.getByRole("button", { name: "Back to App overview", exact: true }).click();
    await expect(app.getByText("Enabled", { exact: true })).toBeVisible();
    await expect(app.getByText("Needs attention", { exact: true })).toHaveCount(0);
});

test("read-only users cannot reassign resolved stage columns", async ({ page }) => {
    await page.goto(`${path}?legacyclosed&readonly`);
    await expect(page.getByRole("button", { name: "Manage stage columns", exact: true })).toBeDisabled();
    await expect(page.getByRole("combobox", { name: "Existing column for stage" })).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites)).toEqual([]);
});
for (const width of [1440, 390]) {
    test(`explicit composition groups tiles but preserves module targets at ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 850 });
        await page.goto(`${path}?store&external&panel&consent&retainedsignal&grouped`);
        await expect(page.getByRole("heading", { name: "Review Suite", exact: true })).toBeVisible();
        await expect(page.getByRole("article")).toHaveCount(3);
        await expect(page.getByRole("heading", { name: "Example ERP", exact: true })).toHaveCount(0);
        await page.getByRole("button", { name: "Manage App modules", exact: true }).click();
        await expect(page.getByRole("article")).toHaveCount(1);
        await page.getByRole("button", { name: "Example ERP", exact: true }).click();
        await page.getByRole("button", { name: "Panel", exact: true }).click();
        const app = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "Example ERP", exact: true }) });
        await app.getByRole("button", { name: "Review App panel", exact: true }).click();
        await expect(app.getByRole("checkbox")).toBeChecked();
        await app.getByRole("button", { name: "Confirm App panel", exact: true }).click();
        await expect.poll(() => page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites.length)).toBe(1);
        expect(await page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites[0])).toEqual({
            url: "/board/fixture/settings/apps/example-erp/panel",
            binding_uid: "binding",
            expected_revision: "a".repeat(64),
            app_revision: "a".repeat(64),
            enabled: true,
            read_signals: true,
        });
        await page.getByRole("button", { name: "Back to App Store", exact: true }).click();
        await expect(page.getByRole("heading", { name: "Example ERP", exact: true })).toHaveCount(0);
        await expect(page.getByRole("article")).toHaveCount(3);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    });
}
test("group discovery failure exposes flat modules with degraded status", async ({ page }) => {
    await page.goto(`${path}?store&external&panel&grouped&groupfail`);
    await expect(page.getByText("App grouping unavailable. Showing individual modules.")).toBeVisible();
    await expect(page.getByRole("heading", { name: "Example ERP", exact: true })).toBeVisible();
    await expect(page.getByRole("article")).toHaveCount(4);
    await expect(page.getByRole("heading", { name: "Review Suite", exact: true })).toHaveCount(0);
});

test("a cached flat catalog never displays standalone tiles before grouping resolves", async ({ page }) => {
    await page.goto(`${path}?store&external&grouped&cachedflat`);
    await expect(page.getByText("Loading...", { exact: true })).toBeVisible();
    await expect(page.getByRole("article")).toHaveCount(0);
    await page.getByRole("button", { name: "Release catalog response", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Review Suite", exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Example ERP", exact: true })).toHaveCount(0);
});
for (const width of [1440, 390]) {
    test(`panel review retains signal consent at ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 850 });
        await page.goto(`${path}?store&external&panel&consent&retainedsignal`);
        await page
            .getByRole("article")
            .filter({ has: page.getByRole("heading", { name: "Example ERP", exact: true }) })
            .getByRole("button")
            .first()
            .click();
        await page.getByRole("button", { name: "Panel", exact: true }).click();
        const app = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "Example ERP", exact: true }) });
        await app.getByRole("button", { name: "Review App panel", exact: true }).click();
        const signal = app.getByRole("checkbox");
        await expect(signal).toBeChecked();
        await signal.uncheck();
        await app.getByRole("button", { name: "Confirm App panel", exact: true }).click();
        await expect.poll(() => page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites.length)).toBe(1);
        expect(await page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites[0])).toMatchObject({
            url: "/board/fixture/settings/apps/example-erp/panel",
            enabled: true,
            read_signals: false,
        });
    });
}
for (const panel of [false, true]) {
    test(`independent app workflow is configurable ${panel ? "with" : "without"} a panel`, async ({ page }) => {
        await page.goto(`${path}?store&external${panel ? "&panel" : ""}`);
        await page
            .getByRole("article")
            .filter({ has: page.getByRole("heading", { name: "Example ERP", exact: true }) })
            .getByRole("button")
            .first()
            .click();
        await page.getByRole("button", { name: "Workflow", exact: true }).click();
        const app = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "Example ERP", exact: true }) });
        await app.getByRole("button", { name: "Configure workflow", exact: true }).click();
        await expect(page.getByRole("heading", { name: "Example ERP", exact: true })).toBeVisible();
        await page.getByRole("combobox").selectOption("two");
        await page.getByRole("button", { name: "Save workflow mapping" }).click();
        await expect.poll(() => page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites.length)).toBe(1);
        expect(await page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites)).toEqual([
            {
                url: "/board/fixture/settings/apps/example-erp/workflow",
                binding_uid: "binding",
                workflow_mapping: { active: "two" },
                expected_revision: "a".repeat(64),
                enable_transitions: false,
            },
        ]);
    });
}
for (const width of [1440, 390]) {
    test(`edit and discard at ${width}px`, async ({ page }) => {
        page.on("console", (msg) => {
            if (msg.type() === "error") console.log("CONSOLE", msg.text());
        });
        page.on("requestfailed", (req) => console.log("FAIL", req.url(), req.failure()));
        page.on("pageerror", (error) => console.log("PAGEERROR", error.message));
        await page.setViewportSize({ width, height: 850 });
        await page.goto(path);

        const mapping = page.getByRole("combobox", { name: "In progress · Required", exact: true });
        await expect(mapping).toHaveAccessibleDescription("Destination selected");
        await expect(mapping).toHaveValue("one");
        await expect(mapping.getByRole("option", { name: "Implementation" })).toHaveCount(1);
        await mapping.selectOption("two");
        await expect(page.getByRole("button", { name: "Retry" })).toBeDisabled();
        await page.getByRole("button", { name: "Discard changes" }).click();
        await expect(mapping).toHaveValue("one");
        await mapping.selectOption("two");
        await page.getByRole("button", { name: "Save workflow mapping" }).click();
        await expect.poll(() => page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites.length)).toBe(1);
        const writes = await page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites);
        expect(writes[0]).toMatchObject({ workflow_mapping: { active: "two" }, enable_transitions: false, expected_revision: "a".repeat(64) });
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    });
}

for (const width of [1440, 390]) {
    for (const create of [false, true]) {
        test(`repair missing stage ${create ? "create" : "assign"} at ${width}px`, async ({ page }) => {
            await page.setViewportSize({ width, height: 850 });
            await page.goto(`${path}?missing`);
            if (create) {
                await page.getByRole("textbox", { name: "New workflow column name" }).fill("In progress");
                await page.getByRole("button", { name: "Create column with stage" }).click();
            } else {
                await page.getByRole("combobox", { name: "Existing column for stage" }).selectOption("two");
                await page.getByRole("button", { name: "Assign stage to column" }).click();
            }
            await expect(page.getByRole("textbox", { name: "New workflow column name" })).toHaveCount(0);
            const writes = await page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites);
            expect(writes).toEqual([
                create
                    ? { name: "In progress", workflow_stage: "active", url: "/board/fixture/column" }
                    : { workflow_stage: "active", expected_workflow_stage: null, url: "/board/fixture/column/two/workflow-stage" },
            ]);
            expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        });
    }
}
test("read-only users cannot repair missing stages", async ({ page }) => {
    await page.goto(`${path}?missing&readonly`);
    await expect(page.getByRole("combobox", { name: "Existing column for stage" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Assign stage to column" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Create column with stage" })).toBeDisabled();
});

test("replacing a board-wide stage requires confirmation", async ({ page }) => {
    await page.goto(`${path}?missing&replace`);
    await page.getByRole("combobox", { name: "Existing column for stage" }).selectOption("two");
    await page.getByRole("button", { name: "Assign stage to column" }).click();
    await expect(page.getByText("Replacing this stage changes")).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites.length)).toBe(0);
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(page.getByRole("button", { name: "Confirm stage replacement" })).toHaveCount(0);
    await page.getByRole("button", { name: "Assign stage to column" }).click();
    await page.getByRole("button", { name: "Confirm stage replacement" }).click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites.length)).toBe(1);
});

for (const width of [1440, 390]) {
    test(`App Store entry and draft preservation at ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 850 });
        await page.goto(`${path}?store`);
        await page
            .getByRole("article")
            .filter({ has: page.getByRole("heading", { name: "GitHub", exact: true }) })
            .getByRole("button")
            .first()
            .click();
        await expect(page.getByRole("heading", { name: "App Store" })).toBeVisible();
        await expect(page.getByRole("heading", { name: "GitHub", exact: true })).toBeVisible();
        await page.getByText("Selected resources: 2", { exact: true }).click();
        await expect(page.getByText("Denied · 1", { exact: true })).toBeVisible();
        await expect(page.getByText("Degraded · 1", { exact: true })).toBeVisible();
        await page.getByRole("button", { name: "Workflow", exact: true }).click();

        await page
            .getByRole("article")
            .filter({ has: page.getByRole("heading", { name: "GitHub" }) })
            .getByRole("button", { name: "Configure workflow", exact: true })
            .click();
        const mapping = page.getByRole("combobox");
        await expect(mapping).toHaveValue("one");
        await mapping.selectOption("two");
        await expect(page.getByRole("button", { name: "Back to App Store" })).toBeDisabled();
        await page.getByRole("button", { name: "Discard changes" }).click();
        await page.getByRole("button", { name: "Back to App Store" }).click();
        await expect(page.getByRole("heading", { name: "App Store" })).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    });
}

test("board App disable confirms and refreshes the stored state", async ({ page }) => {
    await page.goto(`${path}?store&enabled`);
    await page
        .getByRole("article")
        .filter({ has: page.getByRole("heading", { name: "GitHub", exact: true }) })
        .getByRole("button")
        .first()
        .click();
    await page.getByRole("button", { name: "Permissions", exact: true }).click();
    await page.getByRole("button", { name: "Disable App", exact: true }).click();
    expect(await page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites.length)).toBe(0);
    await page.getByRole("button", { name: "Confirm disable App" }).click();
    await expect(page.getByRole("button", { name: "Disable App", exact: true })).toHaveCount(0);
    const writes = await page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites);
    expect(writes).toEqual([{ binding_uid: "binding", expected_revision: "a".repeat(64), url: "/board/fixture/settings/apps/github/disable" }]);
});

for (const locale of ["en-US", "ko-KR", "ja-JP", "zh-CN"]) {
    test(`App resource counts use account locale ${locale}`, async ({ page }) => {
        await page.goto(`${path}?store&large&lang=${locale}`);
        await page
            .getByRole("article")
            .filter({ has: page.getByRole("heading", { name: "GitHub", exact: true }) })
            .getByRole("button")
            .first()
            .click();
        const app = page.locator("article").filter({ has: page.getByRole("heading", { name: "GitHub", exact: true }) });
        await expect(app.locator("summary")).toContainText("2,468");
        await app.locator("summary").click();
        await expect(app).toContainText("1,234");
    });
}

for (const width of [1440, 390]) {
    test(`inbound connections register and disconnect at ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 850 });
        await page.goto(`${path}?store&external`);
        await page
            .getByRole("article")
            .filter({ has: page.getByRole("heading", { name: "Example ERP", exact: true }) })
            .getByRole("button")
            .first()
            .click();
        expect(await page.evaluate(() => (window as unknown as { inboundReads: string[] }).inboundReads.length)).toBe(0);
        await page.getByRole("button", { name: "Manage service connections" }).click();
        await expect(page.getByText("connection1 · Connected", { exact: true })).toBeVisible();
        await page.getByRole("button", { name: "Register service connection", exact: true }).click();
        expect(await page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites.length)).toBe(0);
        await page.getByRole("button", { name: "Confirm", exact: true }).click();
        await expect(page.getByText("connection2 · Connected", { exact: true })).toBeVisible();
        const first = page.getByRole("listitem").filter({ hasText: "connection1" });
        await first.getByRole("button", { name: "Disconnect", exact: true }).click();
        await page.getByRole("button", { name: "Confirm", exact: true }).click();
        await expect(first.getByRole("button", { name: "Disconnect", exact: true })).toBeDisabled();
        expect(await page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites)).toEqual([
            { url: "/settings/apps/registry/example-erp/inbound-connections", app_revision: "a".repeat(64), organization_uid: null },
            { url: "/settings/apps/inbound-connections/connection1/disconnect", expected_revision: "a".repeat(64) },
        ]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    });
}

test("inbound failure blocks another mutation until explicit refresh", async ({ page }) => {
    await page.goto(`${path}?store&external&connectionfail`);
    await page
        .getByRole("article")
        .filter({ has: page.getByRole("heading", { name: "Example ERP", exact: true }) })
        .getByRole("button")
        .first()
        .click();
    await page.getByRole("button", { name: "Manage service connections" }).click();
    await page.getByRole("button", { name: "Disconnect", exact: true }).click();
    await page.getByRole("button", { name: "Confirm", exact: true }).click();
    await expect(page.getByRole("alert")).toContainText("Refresh the list");
    await expect(page.getByRole("button", { name: "Confirm", exact: true })).toBeDisabled();
    await page.getByRole("button", { name: "Retry", exact: true }).click();
    await expect(page.getByRole("alert")).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites.length)).toBe(1);
});

test("permissions show localized names and distinguish available from granted", async ({ page }) => {
    await page.goto(`${path}?store&external&consent&retainedsignal&lang=ko-KR`);
    const app = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "Example ERP", exact: true }) });
    await app.getByRole("button", { name: "앱 관리", exact: true }).click();
    await app.getByRole("button", { name: "권한", exact: true }).click();
    await expect(app.getByText("앱 패널 열기 · 미승인", { exact: true })).toBeVisible();
    await expect(app.getByText("시그널 읽기 · 승인됨", { exact: true })).toBeVisible();
});

test("independent board consent requires explicit selection and save", async ({ page }) => {
    await page.goto(`${path}?store&external&consent`);
    await page
        .getByRole("article")
        .filter({ has: page.getByRole("heading", { name: "Example ERP", exact: true }) })
        .getByRole("button")
        .first()
        .click();
    await page.getByRole("button", { name: "Permissions", exact: true }).click();
    const app = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "Example ERP", exact: true }) });
    await app.getByRole("button", { name: "Review permissions", exact: true }).click();
    await app.getByRole("checkbox", { name: "Open app panel", exact: true }).click();
    expect(await page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites.length)).toBe(0);
    await app.getByRole("button", { name: "Save reviewed permissions", exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites.length)).toBe(1);
    expect(await page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites[0])).toEqual({
        url: "/board/fixture/settings/apps/example-erp/consent",
        app_revision: "a".repeat(64),
        binding_uid: "binding",
        expected_revision: "a".repeat(64),
        capabilities: ["panels.render"],
    });
});

test("open submission is unavailable until cards.create is granted, then saves users scope", async ({ page }) => {
    await page.goto(`${path}?store&external&consent&cardcreate`);
    await page
        .getByRole("article")
        .filter({ has: page.getByRole("heading", { name: "Example ERP", exact: true }) })
        .getByRole("button")
        .first()
        .click();
    await page.getByRole("button", { name: "Permissions", exact: true }).click();
    const app = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "Example ERP", exact: true }) });
    await app.getByRole("button", { name: "Review permissions", exact: true }).click();
    const openSubmission = app.getByRole("checkbox", { name: "Allow any signed-in account to send this app's cards to this board", exact: true });
    await expect(openSubmission).toBeDisabled();
    await expect(openSubmission).not.toBeChecked();
    await app.getByRole("checkbox", { name: "Create cards", exact: true }).click();
    await expect(openSubmission).toBeEnabled();
    await openSubmission.click();
    await expect(openSubmission).toBeChecked();
    await app.getByRole("button", { name: "Save reviewed permissions", exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites.length)).toBe(1);
    expect(await page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites[0])).toEqual({
        url: "/board/fixture/settings/apps/example-erp/consent",
        app_revision: "a".repeat(64),
        binding_uid: "binding",
        expected_revision: "a".repeat(64),
        capabilities: ["cards.create"],
        submission_scope: "users",
    });
});

test("clearing App permissions resets open submission to the members scope", async ({ page }) => {
    await page.goto(`${path}?store&external&consent&cardcreate&opensubmission`);
    await page
        .getByRole("article")
        .filter({ has: page.getByRole("heading", { name: "Example ERP", exact: true }) })
        .getByRole("button")
        .first()
        .click();
    await page.getByRole("button", { name: "Permissions", exact: true }).click();
    const app = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "Example ERP", exact: true }) });
    await app.getByRole("button", { name: "Review permissions", exact: true }).click();
    const openSubmission = app.getByRole("checkbox", { name: "Allow any signed-in account to send this app's cards to this board", exact: true });
    await expect(openSubmission).toBeChecked();
    await app.getByRole("button", { name: "Clear selection", exact: true }).click();
    await expect(openSubmission).not.toBeChecked();
    await app.getByRole("button", { name: "Save reviewed permissions", exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites.length)).toBe(1);
    expect(await page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites[0])).toEqual({
        url: "/board/fixture/settings/apps/example-erp/consent",
        app_revision: "a".repeat(64),
        binding_uid: "binding",
        expected_revision: "a".repeat(64),
        capabilities: [],
        submission_scope: "members",
    });
});

test("apps without cards.create do not offer open submission", async ({ page }) => {
    await page.goto(`${path}?store&external&consent`);
    await page
        .getByRole("article")
        .filter({ has: page.getByRole("heading", { name: "Example ERP", exact: true }) })
        .getByRole("button")
        .first()
        .click();
    await page.getByRole("button", { name: "Permissions", exact: true }).click();
    const app = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "Example ERP", exact: true }) });
    await app.getByRole("button", { name: "Review permissions", exact: true }).click();
    await expect(app.getByRole("checkbox", { name: "Open app panel", exact: true })).toBeVisible();
    const openSubmission = app.getByRole("checkbox", { name: "Allow any signed-in account to send this app's cards to this board", exact: true });
    await expect(openSubmission).toHaveCount(0);
});

test("event-only apps can prepare and grant board event consent", async ({ page }) => {
    await page.goto(`${path}?store&eventonly`);
    const app = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "Event Relay", exact: true }) });
    await app.getByRole("button", { name: "Manage App", exact: true }).click();
    await app.getByRole("button", { name: "Permissions", exact: true }).click();
    await expect(app.getByRole("button", { name: "Prepare permission review", exact: true })).toBeVisible();
    await app.getByRole("button", { name: "Prepare permission review", exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites.length)).toBe(1);
    expect(await page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites[0])).toEqual({
        url: "/board/fixture/settings/apps/event-app/consent",
        app_revision: "a".repeat(64),
    });
    await app.getByRole("button", { name: "Review permissions", exact: true }).click();
    await app.getByRole("checkbox", { name: "Receive events", exact: true }).check();
    await app.getByRole("button", { name: "Save reviewed permissions", exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites.length)).toBe(2);
    expect(await page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites[1])).toEqual({
        url: "/board/fixture/settings/apps/event-app/consent",
        app_revision: "a".repeat(64),
        binding_uid: "binding",
        expected_revision: "a".repeat(64),
        capabilities: ["events.receive"],
    });
});

test("disabled app consent can be revoked while new grants remain blocked", async ({ page }) => {
    await page.goto(`${path}?store&external&consent&consentdisabled`);
    await page
        .getByRole("article")
        .filter({ has: page.getByRole("heading", { name: "Example ERP", exact: true }) })
        .getByRole("button")
        .first()
        .click();
    await page.getByRole("button", { name: "Permissions", exact: true }).click();
    const app = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "Example ERP", exact: true }) });
    await app.getByRole("button", { name: "Review permissions", exact: true }).click();
    await expect(app.getByRole("button", { name: "Save reviewed permissions", exact: true })).toBeDisabled();
    await app.getByRole("button", { name: "Clear selection", exact: true }).click();
    await app.getByRole("button", { name: "Save reviewed permissions", exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites.length)).toBe(1);
    expect(await page.evaluate(() => (window as unknown as { workflowWrites: { capabilities: string[] }[] }).workflowWrites[0].capabilities)).toEqual(
        []
    );
});

test("consent failure requires explicit catalog refresh before another save", async ({ page }) => {
    await page.goto(`${path}?store&external&consent&consentfail`);
    await page
        .getByRole("article")
        .filter({ has: page.getByRole("heading", { name: "Example ERP", exact: true }) })
        .getByRole("button")
        .first()
        .click();
    await page.getByRole("button", { name: "Permissions", exact: true }).click();
    const app = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "Example ERP", exact: true }) });
    await app.getByRole("button", { name: "Review permissions", exact: true }).click();
    await app.getByRole("checkbox", { name: "Open app panel", exact: true }).click();
    await app.getByRole("button", { name: "Save reviewed permissions", exact: true }).click();
    await expect(app.getByRole("alert")).toBeVisible();
    await expect(app.getByRole("button", { name: "Save reviewed permissions", exact: true })).toBeDisabled();
    await app.getByRole("button", { name: "Back and refresh", exact: true }).click();
    await app.getByRole("button", { name: "Review permissions", exact: true }).click();
    await expect(app.getByRole("alert")).toHaveCount(0);
    await expect(app.getByRole("checkbox", { name: "Open app panel", exact: true })).not.toBeChecked();
    expect(await page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites.length)).toBe(1);
});

test("read-only board member can review but cannot consent", async ({ page }) => {
    await page.goto(`${path}?store&external&consent&readonly`);
    await page
        .getByRole("article")
        .filter({ has: page.getByRole("heading", { name: "Example ERP", exact: true }) })
        .getByRole("button")
        .first()
        .click();
    await page.getByRole("button", { name: "Permissions", exact: true }).click();
    const app = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "Example ERP", exact: true }) });
    await app.getByRole("button", { name: "Review permissions", exact: true }).click();
    await expect(app.getByRole("checkbox", { name: "Open app panel", exact: true })).toBeDisabled();
    await expect(app.getByRole("button", { name: "Save reviewed permissions", exact: true })).toBeDisabled();
    await expect(app.getByRole("button", { name: "Clear selection", exact: true })).toBeDisabled();
    expect(await page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites.length)).toBe(0);
});

for (const width of [1440, 390]) {
    test(`service resource selection and removal at ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 850 });
        await page.goto(`${path}?store&external&consent`);
        await page
            .getByRole("article")
            .filter({ has: page.getByRole("heading", { name: "Example ERP", exact: true }) })
            .getByRole("button")
            .first()
            .click();
        await page.getByRole("button", { name: "Manage service connections" }).click();
        await page.getByRole("button", { name: "Manage service resources" }).click();
        await page.getByRole("combobox", { name: "Resource type", exact: true }).selectOption("project");
        await page.getByRole("textbox", { name: "External resource ID", exact: true }).fill("erp-project");
        await page.getByRole("button", { name: "Select resource", exact: true }).click();
        expect(await page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites.length)).toBe(0);
        await page.getByRole("button", { name: "Confirm", exact: true }).click();
        await expect(page.getByRole("button", { name: "Remove selection", exact: true })).toBeVisible();
        await page.getByRole("button", { name: "Remove selection", exact: true }).click();
        await page.getByRole("button", { name: "Confirm", exact: true }).click();
        expect(await page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites)).toEqual([
            {
                url: "/board/fixture/settings/apps/example-erp/inbound-connections/connection1/resources",
                app_revision: "a".repeat(64),
                binding_uid: "binding",
                expected_revision: "b".repeat(64),
                resource_type: "project",
                external_resource_id: "erp-project",
                selected: true,
                expected_access_revision: null,
            },
            {
                url: "/board/fixture/settings/apps/example-erp/inbound-connections/connection1/resources",
                app_revision: "a".repeat(64),
                binding_uid: "binding",
                expected_revision: "b".repeat(64),
                resource_type: "project",
                external_resource_id: "erp-project",
                selected: false,
                expected_access_revision: 1,
            },
        ]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    });
}

test("service resource failure requires refresh", async ({ page }) => {
    await page.goto(`${path}?store&external&consent&resourcefail`);
    await page
        .getByRole("article")
        .filter({ has: page.getByRole("heading", { name: "Example ERP", exact: true }) })
        .getByRole("button")
        .first()
        .click();
    await page.getByRole("button", { name: "Manage service connections" }).click();
    await page.getByRole("button", { name: "Manage service resources" }).click();
    await page.getByRole("combobox", { name: "Resource type", exact: true }).selectOption("project");
    await page.getByRole("textbox", { name: "External resource ID", exact: true }).fill("erp-project");
    await page.getByRole("button", { name: "Select resource", exact: true }).click();
    await page.getByRole("button", { name: "Confirm", exact: true }).click();
    await expect(page.getByRole("alert")).toBeVisible();
    await expect(page.getByRole("button", { name: "Confirm", exact: true })).toBeDisabled();
    await page.getByRole("button", { name: "Retry", exact: true }).click();
    await expect(page.getByRole("alert")).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites.length)).toBe(1);
});

for (const width of [1440, 390]) {
    test(`service credential is displayed once and revoked at ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 850 });
        await page.goto(`${path}?store&external`);
        await page
            .getByRole("article")
            .filter({ has: page.getByRole("heading", { name: "Example ERP", exact: true }) })
            .getByRole("button")
            .first()
            .click();
        await page.getByRole("button", { name: "Manage service connections" }).click();
        await page.getByRole("button", { name: "Manage credentials" }).click();
        await page.getByRole("button", { name: "Issue credential", exact: true }).click();
        expect(await page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites.length)).toBe(0);
        await page.getByRole("button", { name: "Confirm", exact: true }).click();
        await expect(page.getByRole("textbox", { name: "Service credential", exact: true })).toHaveValue("synthetic-once-value");
        await page.getByRole("button", { name: "Hide value", exact: true }).click();
        await expect(page.getByRole("textbox", { name: "Service credential", exact: true })).toHaveCount(0);
        await page.getByRole("button", { name: "Revoke credential", exact: true }).click();
        await page.getByRole("button", { name: "Confirm", exact: true }).click();
        await expect(page.getByRole("button", { name: "Revoke credential", exact: true })).toBeDisabled();
        expect(await page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites)).toEqual([
            { url: "/settings/apps/connections/connection1/credentials", expires_in_seconds: 3600 },
            { url: "/settings/apps/connections/connection1/credentials/credential1/revoke" },
        ]);
        expect(
            await page.evaluate(
                () => JSON.stringify(localStorage).includes("synthetic-once-value") || JSON.stringify(sessionStorage).includes("synthetic-once-value")
            )
        ).toBe(false);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    });
}

test("lost credential response requires receipt recovery without automatic issuance", async ({ page }) => {
    await page.goto(`${path}?store&external&credentialfail`);
    await page
        .getByRole("article")
        .filter({ has: page.getByRole("heading", { name: "Example ERP", exact: true }) })
        .getByRole("button")
        .first()
        .click();
    await page.getByRole("button", { name: "Manage service connections" }).click();
    await page.getByRole("button", { name: "Manage credentials" }).click();
    await page.getByRole("button", { name: "Issue credential", exact: true }).click();
    await page.getByRole("button", { name: "Confirm", exact: true }).click();
    await expect(page.getByRole("alert")).toBeVisible();
    await expect(page.getByRole("button", { name: "Confirm", exact: true })).toBeDisabled();
    await page.getByRole("button", { name: "Retry", exact: true }).click();
    await expect(page.getByRole("button", { name: "Revoke credential", exact: true })).toBeEnabled();
    await expect(page.getByRole("textbox", { name: "Service credential", exact: true })).toHaveCount(0);
    expect(await page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites.length)).toBe(1);
});

test("disabled app exposes credential cleanup but prevents issuance", async ({ page }) => {
    await page.goto(`${path}?store&external&consentdisabled`);
    await page
        .getByRole("article")
        .filter({ has: page.getByRole("heading", { name: "Example ERP", exact: true }) })
        .getByRole("button")
        .first()
        .click();
    await page.getByRole("button", { name: "Manage service connections" }).click();
    await page.getByRole("button", { name: "Manage credentials" }).click();
    await expect(page.getByRole("button", { name: "Issue credential", exact: true })).toBeDisabled();
});

for (const width of [1440, 390]) {
    test(`connection draft survives section navigation at ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 850 });
        await page.goto(`${path}?store`);
        const tile = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "GlitchTip", exact: true }) });
        await tile.getByRole("button", { name: "Manage App", exact: true }).click();
        await page.getByLabel("Instance URL", { exact: true }).fill("https://errors.example.test");
        await page.getByRole("button", { name: "Permissions", exact: true }).click();
        await expect(page.getByLabel("Instance URL", { exact: true })).not.toBeVisible();
        await page.getByRole("button", { name: "Connections", exact: true }).click();
        await expect(page.getByLabel("Instance URL", { exact: true })).toHaveValue("https://errors.example.test");
        const rect = await page.getByRole("article").boundingBox();
        const container = await page.locator("main").boundingBox();
        expect(rect!.width).toBeGreaterThan(container!.width * 0.85);
    });
}

for (const width of [1440, 390]) {
    test(`full group disable requires confirmation and exact revisions at ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 850 });
        await page.goto(`${path}?store&external&panel&consent&enabled&grouped`);
        await page.getByRole("button", { name: "Manage App modules", exact: true }).click();
        await page.getByRole("button", { name: "Disable App group", exact: true }).click();
        expect(await page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites.length)).toBe(0);
        await expect(page.getByText("github · example-erp", { exact: true })).toBeVisible();
        await page.getByRole("button", { name: "Confirm disable App group", exact: true }).click();
        await expect.poll(() => page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites.length)).toBe(1);
        expect(await page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites[0])).toEqual({
            url: "/board/fixture/settings/apps/compositions/review-suite/disable",
            expected_revision: "c".repeat(64),
            binding_revisions: { github: "a".repeat(64), "example-erp": "a".repeat(64) },
        });
        await expect(page.getByRole("article")).toHaveCount(1);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    });
}
test("failed group disable blocks repeated writes until snapshot reload", async ({ page }) => {
    await page.goto(`${path}?store&external&panel&consent&enabled&grouped&groupdisablefail`);
    await page.getByRole("button", { name: "Manage App modules", exact: true }).click();
    await page.getByRole("button", { name: "Disable App group", exact: true }).click();
    const confirm = page.getByRole("button", { name: "Confirm disable App group", exact: true });
    await confirm.click();
    await expect(confirm).toBeDisabled();
    expect(await page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites.length)).toBe(1);
    await page.getByRole("button", { name: "Retry", exact: true }).click();
    await expect(page.getByRole("button", { name: "Disable App group", exact: true })).toBeEnabled();
    expect(await page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites.length)).toBe(1);
});

for (const width of [1440, 390]) {
    test(`module mutation readback failure blocks repeat at ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 850 });
        await page.goto(`${path}?store&enabled&storereadfail`);
        const tile = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "GitHub", exact: true }) });
        await tile.getByRole("button", { name: "Manage App", exact: true }).click();
        await page.getByRole("button", { name: "Permissions", exact: true }).click();
        await page.getByRole("button", { name: "Disable App", exact: true }).click();
        await page.getByRole("button", { name: "Confirm disable App", exact: true }).click();
        await expect(page.getByRole("alert")).toBeVisible();
        await expect(page.getByRole("button", { name: "Disable App", exact: true })).toHaveCount(0);
        await page.getByRole("button", { name: "Retry", exact: true }).click();
        await expect(page.getByRole("button", { name: "Disable App", exact: true })).toHaveCount(0);
        expect(await page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites.length)).toBe(1);
    });
}

test("module write failure requires fresh snapshot before another mutation", async ({ page }) => {
    await page.goto(`${path}?store&enabled&modulewritefail`);
    const tile = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "GitHub", exact: true }) });
    await tile.getByRole("button", { name: "Manage App", exact: true }).click();
    await page.getByRole("button", { name: "Permissions", exact: true }).click();
    await page.getByRole("button", { name: "Disable App", exact: true }).click();
    const confirm = page.getByRole("button", { name: "Confirm disable App", exact: true });
    await confirm.click();
    await expect(confirm).toBeDisabled();
    await page.getByRole("button", { name: "Retry", exact: true }).click();
    await expect(confirm).toBeEnabled();
    expect(await page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites.length)).toBe(1);
});

test("empty app descriptions provide setup guidance for third-party apps", async ({ page }) => {
    await page.goto(`${path}?store&external&panel&blankdescription`);
    const app = page.getByRole("article").filter({ has: page.getByRole("heading", { name: "Example ERP", exact: true }) });
    await expect(
        app.getByText("Connect a service, choose its resources and configure optional features for this board.", { exact: true })
    ).toBeVisible();
    await page
        .getByRole("article")
        .filter({ has: page.getByRole("heading", { name: "GlitchTip", exact: true }) })
        .getByText("Projects, issues and resolution workflows.", { exact: true })
        .waitFor();
    await app.getByRole("button", { name: "Manage App", exact: true }).click();
    await expect(
        app.getByText(
            "Connect your service account and select only the resources this board needs. Connection and permission approval are separate.",
            { exact: true }
        )
    ).toBeVisible();
    await page.getByRole("button", { name: "Panel", exact: true }).click();
    await expect(
        app.getByText("Choose whether this app appears in the side rail. Panel visibility does not grant service permissions.", { exact: true })
    ).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites)).toEqual([]);
});

test("inactive optional stages explain availability without impossible repair actions", async ({ page }) => {
    await page.goto(`${path}?missing&inactive`);
    await expect(page.getByText("This workflow stage is inactive or unavailable. Enable it in workflow settings first.")).toBeVisible();
    await expect(page.getByRole("combobox", { name: "Existing column for stage" })).toHaveCount(0);
    await expect(page.getByRole("textbox", { name: "New workflow column name" })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Assign stage to column", exact: true })).toHaveCount(0);
});

for (const width of [1440, 390]) {
    for (const create of [false, true]) {
        test(`repair invalid destination ${create ? "create" : "assign"} at ${width}px`, async ({ page }) => {
            await page.setViewportSize({ width, height: 850 });
            await page.goto(`${path}?invalid`);
            await expect(page.getByRole("option", { name: "Previous column unavailable" })).toHaveCount(1);
            if (width === 390 && create) {
                await expect(page.getByRole("textbox", { name: "New workflow column name" })).toBeVisible();
                await page.screenshot({ path: ".verification/workflow-invalid-mobile-20261018.png" });
            }
            if (create) {
                await page.getByRole("textbox", { name: "New workflow column name" }).fill("In progress");
                await page.getByRole("button", { name: "Create column with stage" }).click();
            } else {
                await page.getByRole("combobox", { name: "Existing column for stage" }).selectOption("two");
                await page.getByRole("button", { name: "Assign stage to column" }).click();
            }
            await expect.poll(() => page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites.length)).toBe(1);
            const destination = page.getByRole("combobox").first();
            await expect(destination).toHaveValue("deleted");
            await expect(destination.locator("option[value=two]")).toHaveCount(1);
            await destination.selectOption("two");
            await page.getByRole("button", { name: "Save workflow mapping" }).click();
            await expect.poll(() => page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites.length)).toBe(2);
            expect(await page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites[1])).toMatchObject({
                workflow_mapping: { active: "two" },
                expected_revision: "a".repeat(64),
                enable_transitions: false,
            });
            await expect(destination).toHaveValue("two");
            await expect(page.getByRole("option", { name: "Previous column unavailable" })).toHaveCount(0);
            expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
        });
    }
}

// Existing component fixture uses controlled HTTP transport. These are local regressions, not deployed E2E.
for (const width of [1440, 390]) {
    test(`composition keeps module navigation and guards workflow draft at ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 850 });
        await page.goto(`${path}?store&external&panel&consent&grouped`);
        await page.getByRole("button", { name: "Manage App modules", exact: true }).click();
        await page.getByRole("button", { name: "Example ERP", exact: true }).click();
        await page.getByRole("button", { name: "Workflow", exact: true }).click();
        await page.getByRole("button", { name: "Configure workflow", exact: true }).click();
        await page.getByRole("combobox").selectOption("two");
        await expect(page.getByRole("button", { name: "GitHub", exact: true })).toBeDisabled();
        await expect(page.getByRole("button", { name: "Permissions", exact: true })).toBeDisabled();
        await expect(page.getByRole("button", { name: "Disable App group", exact: true })).toBeDisabled();
        await page.getByRole("button", { name: "Discard changes", exact: true }).click();
        await page.getByRole("button", { name: "GitHub", exact: true }).click();
        await expect(page.getByRole("article")).toHaveCount(1);
        await expect(page.getByRole("heading", { name: "GitHub", exact: true })).toBeVisible();
        await expect(page.getByRole("heading", { name: "Review Suite", exact: true })).toBeVisible();
        expect(await page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites)).toEqual([]);
    });

    test(`unvisited connection editors do not request and module draft survives at ${width}px`, async ({ page }) => {
        await page.setViewportSize({ width, height: 850 });
        await page.goto(`${path}?store&external&grouped`);
        await expect(page.getByRole("heading", { name: "Review Suite", exact: true })).toBeVisible();
        const reads = () => page.evaluate(() => (window as unknown as { workflowReads: string[] }).workflowReads);
        expect((await reads()).filter((url) => url.endsWith("/connections"))).toEqual([]);
        await page.getByRole("button", { name: "Manage App modules", exact: true }).click();
        await expect(page.getByRole("heading", { name: "GitHub", exact: true })).toBeVisible();
        expect((await reads()).filter((url) => url.includes("glitchtip") || url.includes("dokploy") || url.includes("example-erp"))).toEqual([]);
        await page.getByRole("button", { name: "Back to App Store", exact: true }).click();
        await page
            .getByRole("article")
            .filter({ has: page.getByRole("heading", { name: "GlitchTip", exact: true }) })
            .getByRole("button")
            .click();
        await page.getByLabel("Instance URL", { exact: true }).fill("https://errors.example.test");
        await page.getByRole("button", { name: "Permissions", exact: true }).click();
        await page.getByRole("button", { name: "Connections", exact: true }).click();
        await expect(page.getByLabel("Instance URL", { exact: true })).toHaveValue("https://errors.example.test");
    });
}

test("composition consent failure remains locked after section and module navigation", async ({ page }) => {
    await page.goto(`${path}?store&external&panel&consent&grouped&consentfail`);
    await page.getByRole("button", { name: "Manage App modules", exact: true }).click();
    await page.getByRole("button", { name: "Example ERP", exact: true }).click();
    await page.getByRole("button", { name: "Permissions", exact: true }).click();
    await page.getByRole("button", { name: "Review permissions", exact: true }).click();
    await page.getByRole("button", { name: "Save reviewed permissions", exact: true }).click();
    await expect(page.getByRole("alert")).toBeVisible();
    await page.getByRole("button", { name: "Panel", exact: true }).click();
    await page.getByRole("button", { name: "GitHub", exact: true }).click();
    await page.getByRole("button", { name: "Example ERP", exact: true }).click();
    await page.getByRole("button", { name: "Permissions", exact: true }).click();
    await expect(page.getByRole("button", { name: "Save reviewed permissions", exact: true })).toBeDisabled();
    expect(await page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites.length)).toBe(1);
});

for (const readonly of [false, true]) {
    test(`composition panel cannot promote policy-disabled or read-only grants: ${readonly}`, async ({ page }) => {
        await page.goto(`${path}?store&external&panel&consent&grouped&consentdisabled${readonly ? "&readonly" : ""}`);
        await page.getByRole("button", { name: "Manage App modules", exact: true }).click();
        await page.getByRole("button", { name: "Example ERP", exact: true }).click();
        await page.getByRole("button", { name: "Panel", exact: true }).click();
        const disable = page.getByRole("button", { name: "Disable App panel", exact: true });
        if (readonly) await expect(disable).toBeDisabled();
        else await expect(disable).toBeEnabled();
        await page.getByRole("button", { name: "Permissions", exact: true }).click();
        await page.getByRole("button", { name: "Review permissions", exact: true }).click();
        await expect(page.getByRole("button", { name: "Save reviewed permissions", exact: true })).toBeDisabled();
        expect(await page.evaluate(() => (window as unknown as { workflowWrites: unknown[] }).workflowWrites)).toEqual([]);
    });
}
