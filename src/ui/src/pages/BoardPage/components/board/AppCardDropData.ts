export const APP_CARD_DRAG_TYPE = "app-panel-card-drag";

export interface AppCardDragPayload {
    type: typeof APP_CARD_DRAG_TYPE;
    projectUID: string;
    appKey: string;
    appName: string;
    title: string;
    description?: string;
    canUsePanelCardsEndpoint?: boolean;
}

export function isAppCardDragData(data: Record<string | symbol, unknown>, projectUID: string): data is typeof data & AppCardDragPayload {
    return (
        data.type === APP_CARD_DRAG_TYPE &&
        data.projectUID === projectUID &&
        typeof data.appKey === "string" &&
        data.appKey.length > 0 &&
        typeof data.appName === "string" &&
        (data.description === undefined || typeof data.description === "string") &&
        (data.canUsePanelCardsEndpoint === undefined || typeof data.canUsePanelCardsEndpoint === "boolean") &&
        typeof data.title === "string" &&
        data.title.trim().length > 0
    );
}
