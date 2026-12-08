import { sanitizeEditorValue } from "@/components/Editor/utils";
import { Routing } from "@langboard/core/constants";
import { api } from "@/core/helpers/Api";
import { TMutationOptions, useQueryMutation } from "@/core/helpers/QueryMutation";
import type { IStore as ICardStore } from "@/core/models/ProjectCard";
import type { IEditorContent } from "@/core/models/Base";
import { Utils } from "@langboard/core/utils";
import type { TCardPriority } from "@langboard/core/constants";
import { useQueryClient } from "@tanstack/react-query";

interface IBaseChangeCardDetailsForm {
    project_uid: string;
    card_uid: string;
}

interface IDetails {
    priority?: TCardPriority;
    title?: string;
    next_action?: string | null;
    description?: IEditorContent;
    expected_description?: string;
    deadline_at?: Date | "";
}

export type TChangeCardDetailsForm = IBaseChangeCardDetailsForm & Partial<IDetails>;

type TChangeCardDetailsResponse = Partial<ICardStore>;

const useChangeCardDetails = (options?: TMutationOptions<TChangeCardDetailsForm, TChangeCardDetailsResponse>) => {
    const { mutate } = useQueryMutation();
    const client = useQueryClient();

    const changeCardDetails = async (params: TChangeCardDetailsForm) => {
        const url = Utils.String.format(Routing.API.BOARD.CARD.CHANGE_DETAILS, {
            uid: params.project_uid,
            card_uid: params.card_uid,
        });
        const details: Partial<IDetails> = {};

        if ("priority" in params) {
            details.priority = params.priority;
        }

        if ("next_action" in params) {
            details.next_action = params.next_action;
        }
        if ("title" in params) {
            details.title = params.title;
        }
        if ("description" in params) {
            details.description = params.description ? sanitizeEditorValue(params.description) : params.description;
        }
        if ("expected_description" in params && params.expected_description !== undefined) {
            details.expected_description = params.expected_description;
        }
        if ("deadline_at" in params) {
            details.deadline_at = params.deadline_at;
        }

        const res = await api.put<TChangeCardDetailsResponse>(url, details, {
            env: {
                interceptToast: options?.interceptToast,
            } as never,
        });
        if ("deadline_at" in details) {
            void client.invalidateQueries({ queryKey: [`get-cards-${params.project_uid}`] });
        }

        return res.data;
    };

    const result = mutate(["change-card-details"], changeCardDetails, {
        ...options,
        retry: 0,
    });

    return result;
};

export default useChangeCardDetails;
