import { expect, test, Page } from "@playwright/test";
const fixture = "/src/pages/BoardPage/components/mcp/BoardMcpConnection.fixture.html";
const url = "https://langboard.example/mcp";
async function transport(page: Page, enabled = true, hasConnection = enabled) {
    const writes: { path: string; body: unknown }[] = [];
    let scopes: string[] = [];
    let state: "pending" | "approved" | "rejected" | "revoked" = "pending";
    await page.route("**/mcp/connections**", (route) => {
        const path = new URL(route.request().url()).pathname;
        if (path.endsWith("/connections"))
            return route.fulfill({
                json: {
                    server: { name: "langboard", transport_url: url, resource: url, enabled },
                    connections: hasConnection ? [{ uid: "ConnectionA", client_id: "authenticated-client" }] : [],
                },
            });
        if (route.request().method() === "PUT") {
            const body = route.request().postDataJSON();
            writes.push({ path, body });
            scopes = body.scopes;
            state = scopes.length ? "approved" : state === "approved" ? "revoked" : "rejected";
        }
        return route.fulfill({
            json: {
                connection_uid: "ConnectionA",
                project_uid: path.split("/").at(-1),
                revision: scopes.length ? 1 : null,
                scopes,
                available_scopes: ["read", "write"],
                state,
                scope_context: { board_uid: path.split("/").at(-1) },
            },
        });
    });
    await page.addInitScript(() => {
        Object.defineProperty(navigator, "clipboard", {
            value: {
                writeText: async (value: string) => {
                    (window as unknown as { copied: string }).copied = value;
                },
            },
        });
    });
    await page.goto(fixture);
    return writes;
}

test("production chooser: keyboard search, details, Advanced and fixed configuration across boards", async ({ page }) => {
    const writes = await transport(page);
    const search = page.getByRole("textbox", { name: "Search clients" });
    await search.fill("codex");
    await expect(page.getByRole("button", { name: /Claude Code/ })).toHaveCount(0);
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await expect(page.getByRole("heading", { name: "Codex", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "All clients" })).toBeFocused();
    await expect(page.locator("pre").first()).toContainText("codex mcp login 'langboard'");
    await page.getByRole("button", { name: "Copy config", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "Copied." })).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { copied: string }).copied)).toContain(url);
    expect(writes).toHaveLength(0);
    await page.getByRole("button", { name: "Switch board" }).click();
    await expect(page.getByText("BoardB", { exact: true })).toBeVisible();
    await expect(page.locator("pre").first()).toContainText(url);
    await page.getByRole("button", { name: "All clients" }).click();
    await expect(search).toBeFocused();
    await search.fill("VS Code");
    await page.getByRole("button", { name: /VS Code Open/ }).click();
    const link = await page.getByRole("link", { name: "One-click install" }).getAttribute("href");
    expect(JSON.parse(decodeURIComponent(link!.split("?")[1]))).toEqual({ name: "langboard", type: "http", url });
    await page.getByText("Advanced", { exact: true }).click();
    await expect(page.locator("details pre").first()).toContainText("mcpServers");
    await expect(page.locator("details")).toContainText(url);
    await expect(page.locator("html")).toHaveJSProperty("scrollWidth", 320);
});

for (const denied of [false, true])
    test(`copy status follows the current locale without another clipboard write; denied=${denied}`, async ({ page }) => {
        const writes = await transport(page);
        let copies = 0;
        await page.exposeFunction("recordCopy", () => copies++);
        await page.evaluate((denied) => {
            navigator.clipboard.writeText = async () => {
                await (window as unknown as { recordCopy: () => Promise<void> }).recordCopy();
                if (denied) throw new Error("denied");
            };
        }, denied);
        await page.getByRole("textbox", { name: "Search clients" }).fill("Codex");
        await page
            .getByRole("button")
            .filter({ has: page.getByText("Codex", { exact: true }) })
            .click();
        await page.getByRole("button", { name: "Copy config", exact: true }).click();
        await expect.poll(() => copies).toBe(1);
        for (const locale of ["ko-KR", "ja-JP", "zh-CN", "en-US"]) {
            const expected = await page.evaluate(
                async ({ locale, denied }) => {
                    const modulePath = "/src/i18n.ts";
                    const i18n = (await import(/* @vite-ignore */ modulePath)).default;
                    await i18n.changeLanguage(locale);
                    return i18n.t(denied ? "mcp.Copy failed" : "mcp.Copied configuration");
                },
                { locale, denied }
            );
            await expect(page.getByRole("status").filter({ hasText: expected })).toBeVisible();
            expect(copies).toBe(1);
            expect(writes).toHaveLength(0);
        }
    });

test("client switching preserves board consent; copies never approve; consent save and revoke use current board", async ({ page }) => {
    const writes = await transport(page);
    for (const client of ["Codex", "Claude Code", "Claude", "Cursor", "VS Code", "Hermes", "OpenClaw"]) {
        await page.getByRole("textbox", { name: "Search clients" }).fill(client);
        await page
            .getByRole("button")
            .filter({ has: page.getByText(client, { exact: true }) })
            .click();
        await expect(page.getByRole("heading", { name: client, exact: true })).toBeVisible();
        if (client === "Cursor") {
            const href = await page.getByRole("link", { name: "One-click install" }).getAttribute("href");
            const params = new URL(href!).searchParams;
            expect(params.get("name")).toBe("langboard");
            expect(JSON.parse(Buffer.from(params.get("config")!, "base64").toString())).toEqual({ url });
        }
        await page.getByRole("button", { name: "Copy config", exact: true }).click();
        await page.getByRole("button", { name: "All clients" }).click();
    }
    expect(writes).toHaveLength(0);
    await page.getByLabel("Choose your verified client connection").selectOption("ConnectionA");
    await expect(page.locator('[data-consent-state="pending"]')).toBeVisible();
    await expect(page.getByText("langboard", { exact: true }).last()).toBeVisible();
    await expect(page.getByText(url, { exact: true }).last()).toBeVisible();
    await expect(page.getByText("BoardA", { exact: true }).last()).toBeVisible();
    await page.getByRole("checkbox", { name: "Read this board" }).check();
    await page.getByRole("button", { name: "Save board access" }).click();
    await expect.poll(() => writes.length).toBe(1);
    await expect(page.locator('[data-consent-state="approved"]')).toBeVisible();
    expect(writes[0]).toEqual({ path: "/mcp/connections/ConnectionA/boards/BoardA", body: { scopes: ["read"], expected_revision: null } });
    await page.getByRole("button", { name: "Revoke this board" }).click();
    await expect.poll(() => writes.length).toBe(2);
    await expect(page.locator('[data-consent-state="revoked"]')).toBeVisible();
    expect(writes[1].body).toEqual({ scopes: [], expected_revision: 1 });
    await page.getByRole("button", { name: "Switch board" }).click();
    await page.getByRole("checkbox", { name: "Read this board" }).check();
    await page.getByRole("button", { name: "Save board access" }).click();
    await expect.poll(() => writes.length).toBe(3);
    expect(writes[2].path).toContain("/boards/BoardB");
});

test("pending consent can be rejected explicitly without granting a scope", async ({ page }) => {
    const writes = await transport(page);
    await page.getByLabel("Choose your verified client connection").selectOption("ConnectionA");
    await expect(page.locator('[data-consent-state="pending"]')).toBeVisible();
    await page.getByRole("button", { name: "Reject access", exact: true }).click();
    await expect.poll(() => writes.length).toBe(1);
    expect(writes[0].body).toEqual({ scopes: [], expected_revision: null });
    await expect(page.locator('[data-consent-state="rejected"]')).toBeVisible();
    await expect(page.getByRole("button", { name: "Save board access", exact: true })).toBeDisabled();
});

test("disabled configuration hides installation and cannot fabricate an authenticated connection", async ({ page }) => {
    const writes = await transport(page, false);
    await expect(page.getByText("Native MCP is not available yet.", { exact: true })).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Search clients" })).toHaveCount(0);
    await expect(page.getByText(url, { exact: true })).toHaveCount(0);
    await expect(page.getByRole("option")).toHaveCount(0);
    await expect(page.getByText(/complete OAuth/i)).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Save board access" })).toHaveCount(0);
    expect(writes).toHaveLength(0);
});

test("unavailable installation keeps recorded connections selectable", async ({ page }) => {
    const writes = await transport(page, false, true);
    await expect(page.getByText("Native MCP is not available yet.", { exact: true })).toBeVisible();
    await page.getByLabel("Choose your verified client connection").selectOption("ConnectionA");
    await expect(page.getByRole("checkbox", { name: "Read this board" })).toBeEnabled();
    expect(writes).toHaveLength(0);
});

test("copy failure permits retry and does not claim connection success; empty search recovers", async ({ page }) => {
    await transport(page);
    await page.getByRole("textbox", { name: "Search clients" }).fill("missing");
    await expect(page.getByRole("status").filter({ hasText: "No matching clients" })).toBeVisible();
    await page.getByRole("textbox", { name: "Search clients" }).fill("Claude Code");
    await page.getByRole("button", { name: /Claude Code Copy/ }).click();
    await page.evaluate(() => {
        navigator.clipboard.writeText = async () => {
            throw new Error("denied");
        };
    });
    await page.getByRole("button", { name: "Copy config", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "Copy failed" })).toBeVisible();
    await page.evaluate(() => {
        navigator.clipboard.writeText = async () => {};
    });
    await page.getByRole("button", { name: "Copy config", exact: true }).click();
    await expect(page.getByRole("status").filter({ hasText: "Copied." })).toBeVisible();
});

test("ChatGPT audience, server URL and download stay aligned across language changes", async ({ page }) => {
    const writes = await transport(page);
    await page.getByRole("button", { name: /ChatGPT/ }).click();
    const customerUrl = new URL("/mcp/customer/stream", url).href;
    const download = page.locator("a[download]");
    await expect(page.getByRole("button", { name: "Internal", exact: true })).toHaveAttribute("aria-pressed", "true");
    await page.getByRole("button", { name: "Customer", exact: true }).click();
    for (const locale of ["ko-KR", "ja-JP", "zh-CN", "en-US"]) {
        const labels = await page.evaluate(async (lang) => {
            const modulePath = "/src/i18n.ts";
            const i18n = (await import(/* @vite-ignore */ modulePath)).default;
            await i18n.changeLanguage(lang);
            return ["ChatGPT plugin audience", "Customer plugin", "Customer plugin access", "Download plugin ZIP", "Copy URL"].map(
                (key) => i18n.t(`mcp.${key}`) as string
            );
        }, locale);
        const group = page.getByRole("group", { name: labels[0] });
        await expect(group.getByRole("button", { name: labels[1] })).toHaveAttribute("aria-pressed", "true");
        await expect(page.getByText(labels[2], { exact: true })).toBeVisible();
        await expect(download).toHaveAccessibleName(labels[3]);
        await expect(download).toHaveAttribute("download", "langboard-customer-chatgpt-plugin.zip");
        await expect(page.locator("pre").first()).toHaveText(customerUrl);
        await page.getByRole("button", { name: labels[4], exact: true }).click();
        await expect.poll(() => page.evaluate(() => (window as unknown as { copied: string }).copied)).toBe(customerUrl);
    }
    await page.getByRole("button", { name: "Internal", exact: true }).click();
    await expect(download).toHaveAttribute("download", "langboard-chatgpt-plugin.zip");
    await page.getByRole("button", { name: "Copy URL", exact: true }).click();
    await expect.poll(() => page.evaluate(() => (window as unknown as { copied: string }).copied)).toBe(url);
    expect(writes).toEqual([]);
});
