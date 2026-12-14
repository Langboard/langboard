export interface ICardDeleteVisibilityInput {
    archivedAt?: unknown;
    canDelete?: boolean;
    canDeleteImmediately?: boolean;
    hasRoleDelete: boolean;
    isAdmin: boolean;
}

export function canShowCardDeleteAction({
    archivedAt,
    canDelete,
    canDeleteImmediately,
    hasRoleDelete,
    isAdmin,
}: ICardDeleteVisibilityInput): boolean {
    return Boolean((archivedAt || canDeleteImmediately) && canDelete && (hasRoleDelete || isAdmin));
}

export function isImmediateDisposableDelete(archivedAt?: unknown): boolean {
    return !archivedAt;
}

export function isArchiveRequiredDeleteConflict(
    status?: number,
    data?: unknown
): { matched: boolean; reason: string | null } {
    if (status !== 409 || !data || typeof data !== "object") {
        return { matched: false, reason: null };
    }
    const payload = data as { code?: unknown; reason?: unknown };
    if (payload.code !== "CARD_DELETE_ARCHIVE_REQUIRED") {
        return { matched: false, reason: null };
    }
    return {
        matched: true,
        reason: typeof payload.reason === "string" && payload.reason.length > 0 ? payload.reason : null,
    };
}
