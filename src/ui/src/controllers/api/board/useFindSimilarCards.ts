import { api } from "@/core/helpers/Api";
import { useQuery } from "@tanstack/react-query";

export interface ISimilarCardItem {
    uid: string;
    title: string;
    column_name: string;
    workflow_stage: string | null;
    is_archived: boolean;
    completed: boolean;
    updated_at: string | null;
    match_source: "title" | "description" | "title_and_description";
}

interface ISimilarCardsResponse {
    cards: ISimilarCardItem[];
}

export interface IUseFindSimilarCardsParams {
    projectUID: string;
    query: string;
    description?: string;
    limit?: number;
    enabled?: boolean;
    actorKey?: string;
}

export default function useFindSimilarCards({
    projectUID,
    query,
    description,
    limit = 5,
    enabled = true,
    actorKey,
}: IUseFindSimilarCardsParams) {
    const trimmedQuery = query.trim();
    const trimmedDescription = description?.trim() ?? "";
    const boundedQuery = trimmedQuery.slice(0, 200);
    const boundedDescription = trimmedDescription ? trimmedDescription.slice(0, 500) : undefined;
    const isEnabled = enabled && !!projectUID && boundedQuery.length >= 3;

    return useQuery({
        queryKey: ["board-similar-cards", projectUID, actorKey ?? "", boundedQuery, boundedDescription ?? "", limit],
        enabled: isEnabled,
        retry: false,
        gcTime: 0,
        staleTime: 10_000,
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
        queryFn: async ({ signal }): Promise<ISimilarCardItem[]> => {
            const { data } = await api.get<ISimilarCardsResponse>(`/board/${encodeURIComponent(projectUID)}/cards/similar`, {
                params: {
                    q: boundedQuery,
                    ...(boundedDescription ? { description: boundedDescription } : {}),
                    limit,
                },
                signal,
                env: { interceptToast: true } as never,
            });
            return data.cards ?? [];
        },
    });
}
