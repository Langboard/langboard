import { Routing } from "@langboard/core/constants";
import { api } from "@/core/helpers/Api";
import { TMutationOptions, useQueryMutation } from "@/core/helpers/QueryMutation";
import { ProjectCardAttachment } from "@/core/models";
import { Utils } from "@langboard/core/utils";

export interface IDeleteCardAttachmentForm {
    project_uid: string;
    card_uid: string;
    attachment_uid: string;
    force?: boolean;
}

export interface ICardAttachmentDeleteImpactCommentRef {
    comment_uid?: string;
    author?: string;
    author_name?: string;
    preview?: string;
    content_preview?: string;
}

export interface ICardAttachmentDeleteImpact {
    referenced: boolean;
    reference_count?: number;
    description_references?: number;
    comment_references?: ICardAttachmentDeleteImpactCommentRef[];
}

export interface IDeletedCardAttachment {
    uid: string;
    name: string;
    url?: string;
    size?: number;
    mime_type?: string | null;
    deleted_at?: string | null;
}

export interface IRestoreCardAttachmentForm {
    project_uid: string;
    card_uid: string;
    attachment_uid: string;
}

const useDeleteCardAttachment = (options?: TMutationOptions<IDeleteCardAttachmentForm>) => {
    const { mutate, queryClient } = useQueryMutation();

    const deleteCardAttachment = async (params: IDeleteCardAttachmentForm) => {
        const url = Utils.String.format(Routing.API.BOARD.CARD.ATTACHMENT.DELETE, {
            uid: params.project_uid,
            card_uid: params.card_uid,
            attachment_uid: params.attachment_uid,
        });
        const res = await api.delete(url, {
            params: params.force !== undefined ? { force: params.force } : undefined,
            env: {
                interceptToast: options?.interceptToast,
            } as never,
        });
        void queryClient.invalidateQueries({
            queryKey: ["deleted-card-attachments", params.project_uid, params.card_uid],
        });
        return res.data;
    };

    const result = mutate(["delete-card-attachment"], deleteCardAttachment, {
        ...options,
        retry: 0,
    });

    return result;
};

export const useCardAttachmentDeleteImpact = (
    params: { project_uid: string; card_uid: string; attachment_uid: string },
    options?: { enabled?: boolean }
) => {
    const { query } = useQueryMutation();

    const fetchDeleteImpact = async (): Promise<ICardAttachmentDeleteImpact> => {
        const url = Utils.String.format(Routing.API.BOARD.CARD.ATTACHMENT.DELETE_IMPACT, {
            uid: params.project_uid,
            card_uid: params.card_uid,
            attachment_uid: params.attachment_uid,
        });
        const res = await api.get<ICardAttachmentDeleteImpact>(url, {
            env: {
                interceptToast: false,
            } as never,
        });
        return res.data;
    };

    return query(
        ["card-attachment-delete-impact", params.project_uid, params.card_uid, params.attachment_uid],
        fetchDeleteImpact,
        {
            enabled: options?.enabled ?? false,
            staleTime: 0,
            retry: 0,
        }
    );
};

export const useDeletedCardAttachments = (
    params: { project_uid: string; card_uid: string },
    options?: { enabled?: boolean }
) => {
    const { query } = useQueryMutation();

    const fetchDeletedAttachments = async (): Promise<IDeletedCardAttachment[]> => {
        const url = Utils.String.format(Routing.API.BOARD.CARD.ATTACHMENT.DELETED_LIST, {
            uid: params.project_uid,
            card_uid: params.card_uid,
        });
        const res = await api.get(url, {
            env: {
                interceptToast: false,
            } as never,
        });
        const data = res.data;
        if (Array.isArray(data)) {
            return data as IDeletedCardAttachment[];
        }
        if (Array.isArray(data?.items)) {
            return data.items as IDeletedCardAttachment[];
        }
        if (Array.isArray(data?.attachments)) {
            return data.attachments as IDeletedCardAttachment[];
        }
        return [];
    };

    return query(
        ["deleted-card-attachments", params.project_uid, params.card_uid],
        fetchDeletedAttachments,
        {
            enabled: (options?.enabled ?? true) && Boolean(params.project_uid && params.card_uid),
            retry: 0,
        }
    );
};

export const useRestoreCardAttachment = (options?: TMutationOptions<IRestoreCardAttachmentForm>) => {
    const { mutate, queryClient } = useQueryMutation();

    const restoreCardAttachment = async (params: IRestoreCardAttachmentForm) => {
        const url = Utils.String.format(Routing.API.BOARD.CARD.ATTACHMENT.RESTORE, {
            uid: params.project_uid,
            card_uid: params.card_uid,
            attachment_uid: params.attachment_uid,
        });
        const res = await api.post(
            url,
            {},
            {
                env: {
                    interceptToast: options?.interceptToast,
                } as never,
            }
        );
        const restored = res.data?.attachment ?? res.data;
        if (restored && typeof restored === "object" && "uid" in restored) {
            ProjectCardAttachment.Model.fromOne(restored, true);
        }
        void queryClient.invalidateQueries({
            queryKey: ["deleted-card-attachments", params.project_uid, params.card_uid],
        });
        return res.data;
    };

    return mutate(["restore-card-attachment"], restoreCardAttachment, {
        ...options,
        retry: 0,
    });
};

export default useDeleteCardAttachment;
