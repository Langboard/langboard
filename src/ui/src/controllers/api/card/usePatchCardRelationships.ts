import { Routing } from "@langboard/core/constants";
import { api, requestEnv } from "@/core/helpers/Api";
import { TMutationOptions, useQueryMutation } from "@/core/helpers/QueryMutation";
import { addCardRelationships } from "@/controllers/socket/card/syncCardRelationships";
import type { ProjectCardRelationship } from "@/core/models";
import { Utils } from "@langboard/core/utils";

export const MAX_GRAPH_EDGE_CHANGES = 25;

interface IPatchCardRelationshipsResponse {
    created_relationships: ProjectCardRelationship.Interface[];
}

export interface ICardGraphEdge {
    parent_ref: string;
    child_ref: string;
    relationship_type_uid: string;
}

export interface IPatchCardRelationshipsForm {
    project_uid: string;
    card_uid: string;
    add_edges: ICardGraphEdge[];
}

const usePatchCardRelationships = (options?: TMutationOptions<IPatchCardRelationshipsForm>) => {
    const { mutate } = useQueryMutation();
    const patchCardRelationships = async (params: IPatchCardRelationshipsForm) => {
        const url = Utils.String.format(Routing.API.BOARD.CARD.PATCH_RELATIONSHIPS, {
            uid: params.project_uid,
            card_uid: params.card_uid,
        });
        const response = await api.post<IPatchCardRelationshipsResponse>(
            url,
            {
                new_cards: [],
                add_edges: params.add_edges,
                remove_relationship_uids: [],
            },
            { env: requestEnv(options?.interceptToast) }
        );
        // A patch returns only the new edges, never the full incident graph.
        addCardRelationships(response.data.created_relationships);
        return response.data;
    };

    return mutate<IPatchCardRelationshipsForm, unknown>(["patch-card-relationships"], patchCardRelationships, {
        ...options,
        retry: 0,
    });
};

export default usePatchCardRelationships;
