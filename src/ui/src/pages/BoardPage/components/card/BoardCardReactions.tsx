import ReactionCounter, { type TReactionEmoji } from "@/components/ReactionCounter";
import { resolveReactionActorNames } from "@/components/ReactionCounter/reactionActorNames";
import { api } from "@/core/helpers/Api";
import { useBoardCard } from "@/core/providers/BoardCardProvider";
import useAuthStore from "@/core/stores/AuthStore";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";
import { useTranslation } from "react-i18next";

interface ReactionResponse {
    reactions: Partial<Record<TReactionEmoji, string[]>>;
}

export default function BoardCardReactions() {
    const [t] = useTranslation();
    const { projectUID, card, currentUser } = useBoardCard();
    const members = card.useForeignFieldArray("project_members");
    const session = useAuthStore((state) => state.getSessionVersion());
    const path = `/board/${projectUID}/card/${card.uid}/reactions`;
    const queryKey = ["card-reactions", projectUID, card.uid, currentUser.uid, session];
    const queryClient = useQueryClient();
    const saving = useRef(false);
    const query = useQuery({
        queryKey,
        queryFn: async ({ signal }) => {
            const { data } = await api.get<ReactionResponse>(path, { signal });
            if (!data?.reactions || typeof data.reactions !== "object" || Array.isArray(data.reactions)) {
                throw new Error("Invalid card reactions response");
            }
            return data;
        },
        retry: false,
        refetchInterval: 15000,
    });
    const mutation = useMutation({
        mutationFn: async ({ reaction, active }: { reaction: TReactionEmoji; active: boolean }) =>
            (await api.put<ReactionResponse>(path, { reaction, active })).data,
        onMutate: () => queryClient.cancelQueries({ queryKey, exact: true }),
        onSuccess: (data) => {
            if (useAuthStore.getState().getSessionVersion() === session) queryClient.setQueryData(queryKey, data);
        },
        onSettled: () => {
            saving.current = false;
            return queryClient.invalidateQueries({ queryKey, exact: true });
        },
    });

    if (!query.data) {
        return query.isError ? (
            <button type="button" className="text-xs text-muted-foreground underline" onClick={() => void query.refetch()}>
                {t("reaction.Card reactions")} · {t("common.Retry")}
            </button>
        ) : null;
    }

    const { reactions } = query.data;
    const actors = members.map((member) => ({
        uid: member.uid,
        name: `${member.firstname} ${member.lastname}`.trim() || member.username,
    }));
    const names = Object.fromEntries(
        Object.entries(reactions).map(([reaction, uids]) => [reaction, resolveReactionActorNames(uids ?? [], actors, t("common.Unknown User"))])
    );

    return (
        <section aria-label={t("reaction.Card reactions")} className="flex min-w-0 flex-wrap items-center gap-2">
            <ReactionCounter
                reactions={reactions}
                reactionActorNames={names}
                isActiveReaction={(_, uids) => uids.includes(currentUser.uid)}
                disabled={mutation.isPending}
                toggleCallback={(reaction) => {
                    if (saving.current || mutation.isPending) return;
                    saving.current = true;
                    mutation.mutate({ reaction, active: !reactions[reaction]?.includes(currentUser.uid) });
                }}
            />
            {mutation.isError && (
                <p role="alert" className="text-xs text-destructive">
                    {t("reaction.Card reaction failed")}
                </p>
            )}
        </section>
    );
}
