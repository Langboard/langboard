import IconComponent from "@/components/base/IconComponent";
import MultiSelectAssignee, { IFormProps, TSaveHandler } from "@/components/MultiSelectAssignee";
import { api } from "@/core/helpers/Api";
import { User } from "@/core/models";
import { useBoardCard } from "@/core/providers/BoardCardProvider";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useDecisions } from "./DecisionContext";

export default function BoardCardApprovers({ standalone = false }: { standalone?: boolean }) {
    const [t] = useTranslation();
    const { card, projectUID, currentUser, canEditCard, boardMemberSnapshot } = useBoardCard();
    const { reload } = useDecisions();
    const members = card.useForeignFieldArray("project_members");
    const visibility = card.useField("visibility");
    const revision = card.useField("last_change_seq");
    const path = `/board/${projectUID}/card/${card.uid}/approvers`;
    const { data, refetch } = useQuery({
        queryKey: ["card-approvers", currentUser.uid, projectUID, card.uid, revision],
        queryFn: async ({ signal }) => (await api.get<{ user_ids: string[] }>(path, { signal })).data,
    });
    const mutation = useMutation({
        mutationFn: (ids: string[]) => api.put(path, { user_ids: ids, expected_user_ids: data?.user_ids ?? [] }),
        onSettled: () => {
            void refetch();
            reload();
        },
    });
    if (!Array.isArray(data?.user_ids) || (!canEditCard && !data.user_ids.length)) return null;
    const users = [...new Map([...(boardMemberSnapshot || []), ...members].map((user) => [user.uid, user])).values()];
    const candidates = visibility === "PRIVATE" ? users.filter((user) => user.uid === currentUser.uid) : users;
    const selected = users.filter((user) => data.user_ids.includes(user.uid));
    const save = async (items: User.TModel[]) => {
        const unknownIds = data.user_ids.filter((uid) => !selected.some((user) => user.uid === uid));
        await mutation.mutateAsync([...unknownIds, ...items.map((user) => user.uid)]);
    };

    return (
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 rounded-lg border bg-muted/25 px-3 py-2">
            {standalone ? (
                <div className="flex min-w-0 items-center gap-3">
                    <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
                        <IconComponent icon="clipboard-check" size="5" aria-hidden="true" />
                    </span>
                    <div className="min-w-0">
                        <h3 className="font-semibold">{t("card.decision.Decisions")}</h3>
                        <p className="text-xs text-muted-foreground">{t("card.decision.Additional approvers")}</p>
                    </div>
                </div>
            ) : (
                <p className="text-sm font-medium">{t("card.decision.Additional approvers")}</p>
            )}
            <MultiSelectAssignee.Popover
                popoverButtonProps={{
                    size: "icon",
                    "aria-label": t("card.decision.Additional approvers"),
                    title: t("card.decision.Additional approvers"),
                }}
                canEdit={canEditCard && !mutation.isPending}
                saveOnChange
                inlineOptions
                save={save as TSaveHandler}
                allSelectables={candidates}
                selectedAssignees={selected}
                originalAssignees={selected}
                createSearchKeywords={((user: User.TModel) => [user.email, user.firstname, user.lastname]) as IFormProps["createSearchKeywords"]}
                createLabel={((user: User.TModel) => `${user.firstname} ${user.lastname}`.trim()) as IFormProps["createLabel"]}
                placeholder={t("card.Select members...")}
            />
            {mutation.isError && (
                <p role="alert" className="text-sm">
                    {t("card.decision.Request failed")}
                </p>
            )}
        </div>
    );
}
