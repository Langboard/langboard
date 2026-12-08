export type TActivityChannel = "human_ui" | "mcp" | "api" | "bot";

const CARD_UPDATE_ACTION = "card_update";
const ALL_ACTIONS = "*";

export function resolveActivityChannelKey(channel: unknown): string | null {
    if (channel === "human_ui" || channel === "mcp" || channel === "api" || channel === "bot") {
        return `activity.channel.${channel}`;
    }
    return null;
}

export function extractActivityDescriptionContent(value: unknown): string | null {
    if (typeof value === "string") {
        return value;
    }
    if (value && typeof value === "object" && "content" in value && typeof (value as { content?: unknown }).content === "string") {
        return (value as { content: string }).content;
    }
    return null;
}

export interface IDescriptionRestoreEligibilityInput {
    projectUID?: string | null;
    cardUID?: string | null;
    isProjectDeleted?: boolean;
    isCardDeleted?: boolean;
    beforeValue: unknown;
    cardModel?: {
        archived_at?: unknown;
        source_type?: string | null;
        linked_resource?: unknown;
        description?: { content?: unknown } | null;
        current_auth_role_actions?: readonly string[] | null;
    } | null;
    projectRoleActions?: readonly string[] | null;
}

export interface IDescriptionRestoreTarget {
    projectUID: string;
    cardUID: string;
    beforeContent: string;
    currentDescription: string;
}

export function resolveDescriptionRestoreTarget(input: IDescriptionRestoreEligibilityInput): IDescriptionRestoreTarget | null {
    if (!input.projectUID || !input.cardUID) {
        return null;
    }
    if (input.isProjectDeleted || input.isCardDeleted) {
        return null;
    }
    if (input.beforeValue === undefined || input.beforeValue === null) {
        return null;
    }

    const beforeContent = extractActivityDescriptionContent(input.beforeValue);
    if (beforeContent === null) {
        return null;
    }

    const card = input.cardModel;
    if (!card || card.archived_at || card.source_type || card.linked_resource) {
        return null;
    }
    if (typeof card.description?.content !== "string") {
        return null;
    }

    const currentDescription = card.description.content;
    if (currentDescription === beforeContent) {
        return null;
    }

    const actions = card.current_auth_role_actions ?? input.projectRoleActions ?? [];
    if (!actions.includes(ALL_ACTIONS) && !actions.includes(CARD_UPDATE_ACTION)) {
        return null;
    }

    return {
        projectUID: input.projectUID,
        cardUID: input.cardUID,
        beforeContent,
        currentDescription,
    };
}
