import type { TFunction } from "i18next";
import type { CatalogApp } from "@/controllers/api/board/useBoardAppCatalog";
interface NativePanelPreset {
    id: string;
    badge: string;
    title: string;
    description: string;
}

function cardBody(surfaceId: string, heading: string, caption: string) {
    const components = [
        { id: "root", component: "Card", child: "col" },
        { id: "col", component: "Column", children: ["t", "d"] },
        { id: "t", component: "Text", text: "**" + heading + "**", variant: "body" },
        { id: "d", component: "Text", text: caption, variant: "caption" },
    ];
    const payload = [
        { version: "1.0", createSurface: { surfaceId, catalogId: "https://a2ui.org/specification/v1_0/catalogs/basic/catalog.json", components } },
    ];
    return "```a2ui\n" + JSON.stringify(payload) + "\n```";
}

export function panelPresets(app: Pick<CatalogApp, "key" | "name" | "panel">, t: TFunction): NativePanelPreset[] {
    switch (app.key) {
        case "github":
            return [
                {
                    id: "gh-pr",
                    badge: t("project.nativePanel.PR badge"),
                    title: t("project.nativePanel.PR title"),
                    description: cardBody("gh-pr-card", t("project.nativePanel.PR heading"), t("project.nativePanel.PR caption")),
                },
                {
                    id: "gh-issue",
                    badge: t("project.nativePanel.Issue badge"),
                    title: t("project.nativePanel.Issue title"),
                    description: t("project.nativePanel.Issue description"),
                },
            ];
        case "glitchtip":
            return [
                {
                    id: "gt-error",
                    badge: t("project.nativePanel.Error badge"),
                    title: t("project.nativePanel.Error title"),
                    description: cardBody("gt-err-card", t("project.nativePanel.Error heading"), t("project.nativePanel.Error caption")),
                },
            ];
        case "dokploy":
            return [
                {
                    id: "dk-deploy",
                    badge: t("project.nativePanel.Deploy badge"),
                    title: t("project.nativePanel.Deploy title"),
                    description: cardBody("dk-dep-card", t("project.nativePanel.Deploy heading"), t("project.nativePanel.Deploy caption")),
                },
            ];
        default:
            return [
                {
                    id: app.key + "-default",
                    badge: app.panel?.name ?? app.name,
                    title: t("project.nativePanel.New card", { app: app.panel?.name ?? app.name }),
                    description: t("project.nativePanel.New description", { app: app.name }),
                },
            ];
    }
}
