export const SIMILAR_CARDS_MIN_QUERY_LENGTH = 3;
export const SIMILAR_CARDS_DEBOUNCE_MS = 300;

export interface ISimilarCardClickEvent {
    button?: number;
    metaKey?: boolean;
    ctrlKey?: boolean;
    shiftKey?: boolean;
    altKey?: boolean;
}

export interface INavigateToSimilarCardParams {
    projectUID: string;
    cardUID: string;
    cancelEdit: () => void;
    navigate: (path: string) => void;
}

export function normalizeSimilarCardQuery(title: string): string {
    return title.replace(/\n/g, " ").trim();
}

export function shouldFetchSimilarCards(isEditing: boolean, canWrite: boolean, title: string): boolean {
    return isEditing && canWrite && normalizeSimilarCardQuery(title).length >= SIMILAR_CARDS_MIN_QUERY_LENGTH;
}

export function buildSimilarCardPath(projectUID: string, cardUID: string): string {
    return `/board/${projectUID}/${cardUID}`;
}

export function shouldHandleSimilarCardClick(event: ISimilarCardClickEvent): boolean {
    return (
        (event.button ?? 0) === 0 &&
        !event.metaKey &&
        !event.ctrlKey &&
        !event.shiftKey &&
        !event.altKey
    );
}

/**
 * Close the add-card composer without triggering useChangeEditMode's save/auto-create
 * before navigating to an existing similar card.
 */
export function navigateToSimilarCard({ projectUID, cardUID, cancelEdit, navigate }: INavigateToSimilarCardParams): string {
    const targetPath = buildSimilarCardPath(projectUID, cardUID);
    cancelEdit();
    navigate(targetPath);
    return targetPath;
}
