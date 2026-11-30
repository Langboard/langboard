import MultiSelectAssignee, { IFormProps, TSaveHandler } from "@/components/MultiSelectAssignee";
import Toast from "@/components/base/Toast";
import Button from "@/components/base/Button";
import useAddCardAssignedUser from "@/controllers/api/card/useAddCardAssignedUser";
import useUpdateCardAssignedUsers from "@/controllers/api/card/useUpdateCardAssignedUsers";
import useGetCardDetails from "@/controllers/api/card/useGetCardDetails";
import useGetProject from "@/controllers/api/board/useGetProject";
import useGetProjectDetails from "@/controllers/api/board/useGetProjectDetails";
import { api } from "@/core/helpers/Api";
import { Routing } from "@langboard/core/constants";
import { Utils } from "@langboard/core/utils";
import setupApiErrorHandler from "@/core/helpers/setupApiErrorHandler";
import { Project, User } from "@/core/models";
import { ProjectRole } from "@/core/models/roles";
import { useBoardCard } from "@/core/providers/BoardCardProvider";
import { useBoard } from "@/core/providers/BoardProvider";
import { cn } from "@/core/utils/ComponentUtils";
import { memo, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { UserAvatarList } from "@/components/UserAvatarList";
import BoardActiveWorkerAvatar from "@/pages/BoardPage/components/board/BoardActiveWorkerAvatar";

const BoardCardMemberList = memo(() => {
    const { projectUID, boardProject, boardMemberSnapshot: boardMemberSnapshotProp, card, currentUser, canEditCard, isCardEditing } = useBoardCard();
    const boardUID = card.project_uid || projectUID;
    const { project, members: boardMemberSnapshotFromContext, hasRoleAction: hasBoardRoleAction } = useBoard();
    const [memberPickerOpen, setMemberPickerOpen] = useState(false);
    const boardDirectory = typeof project.useForeignFieldArray === "function" ? project.useForeignFieldArray("all_members", [memberPickerOpen]) : [];
    const fieldBoardMembers = typeof project.useField === "function" ? (project.useField("all_members") as User.TModel[] | undefined) ?? [] : [];
    const directBoardMembers = Array.isArray(project.all_members) ? project.all_members : [];
    const directProjectMembers = Array.isArray((project as any).project_members) ? (project as any).project_members : [];
    const [t] = useTranslation();
    const canEdit = canEditCard || hasBoardRoleAction(ProjectRole.EAction.CardUpdate);
    const projectMembers = card.useForeignFieldArray("project_members");
    const { data: boardDetails } = useGetProject({ uid: boardUID }, { interceptToast: true });
    const { data: boardSnapshot } = useGetProjectDetails({ uid: boardUID, includeCards: false }, { interceptToast: true });
    const storedBoardProject = Project.Model.useModel(boardUID, [boardUID]);
    const canonicalBoardProject = boardProject ?? storedBoardProject ?? Project.Model.getModel(boardUID);
    const fetchedBoardMembers = [
        ...(boardMemberSnapshotProp ?? []),
        ...(canonicalBoardProject?.useForeignFieldArray("all_members") ?? []),
        ...(boardDetails?.project?.useForeignFieldArray("all_members") ?? []),
        ...(boardSnapshot?.project?.useForeignFieldArray("all_members") ?? []),
        ...(Array.isArray(canonicalBoardProject?.all_members) ? canonicalBoardProject.all_members : []),
        ...(Array.isArray(boardDetails?.project?.all_members) ? boardDetails.project.all_members : []),
        ...(Array.isArray(boardSnapshot?.project?.all_members) ? boardSnapshot.project.all_members : []),
    ];
    const { data: cardDetails } = useGetCardDetails({
        project_uid: boardUID,
        card_uid: card.uid,
        sections: ["description"],
    });
    const [memberSearch, setMemberSearch] = useState("");
    const [assignedMembers, setAssignedMembers] = useState<User.TModel[]>([]);
    const [memberCandidates, setMemberCandidates] = useState<User.TModel[]>([]);
    const extractMembers = (payload: unknown): User.TModel[] => {
        const found: User.Interface[] = [];
        const visit = (value: unknown, depth: number) => {
            if (depth > 4 || value === null || typeof value !== "object") return;
            if (Array.isArray(value)) {
                for (const item of value) visit(item, depth + 1);
                return;
            }
            const record = value as Record<string, unknown>;
            if (typeof record.uid === "string" && (typeof record.email === "string" || typeof record.firstname === "string")) {
                found.push(record as unknown as User.Interface);
                return;
            }
            for (const child of Object.values(record)) visit(child, depth + 1);
        };
        visit(payload, 0);
        return User.Model.fromArray(found, true);
    };
    useEffect(() => {
        const controller = new AbortController();
        const url = Utils.String.format(Routing.API.BOARD.GET, { uid: boardUID });
        const assignedUsersUrl = `/board/${boardUID}/assigned-users`;
        Promise.allSettled([
            api.get(url, { signal: controller.signal }),
            api.get(assignedUsersUrl, { signal: controller.signal }),
        ])
            .then(([projectResult, assignedUsersResult]) => {
                const members =
                    projectResult.status === "fulfilled"
                        ? extractMembers(projectResult.value.data)
                        : [];
                const assignedUsers =
                    assignedUsersResult.status === "fulfilled"
                        ? extractMembers(assignedUsersResult.value.data)
                        : [];
                const mergedMembers = new Map(members.map((member) => [member.uid, member]));
                assignedUsers.forEach((member) => mergedMembers.set(member.uid, member));
                const candidates = [...mergedMembers.values()];
                setAssignedMembers(candidates);
                setMemberCandidates(candidates);
            })
            .catch(() => undefined);

        return () => controller.abort();
    }, [boardUID]);
    useEffect(() => {
        const query = memberSearch.trim();
        if (!memberPickerOpen) {
            return;
        }

        const controller = new AbortController();
        api.get(Utils.String.format(Routing.API.BOARD.MEMBER_CANDIDATES, { uid: boardUID }), {
            signal: controller.signal,
            params: query ? { query } : undefined,
        })
            .then((response) => {
                const fetchedMembers = extractMembers(response.data);
                if (query) {
                    setMemberCandidates(fetchedMembers);
                    return;
                }

                setMemberCandidates((currentMembers) => {
                    const members = new Map(currentMembers.map((member) => [member.uid, member]));
                    fetchedMembers.forEach((member) => members.set(member.uid, member));
                    return [...members.values()];
                });
            })
            .catch(() => undefined);

        return () => controller.abort();
    }, [memberPickerOpen, memberSearch, boardUID]);
    const detailMembers = cardDetails?.card?.useForeignFieldArray("project_members") ?? [];
    const directDetailMembers = Array.isArray((cardDetails?.card as any)?.project_members) ? (cardDetails?.card as any).project_members : [];
    const boardMembers = useMemo(() => {
        const members = new Map<string, User.TModel>();
        for (const member of [
            ...boardMemberSnapshotFromContext,
            ...fetchedBoardMembers,
            ...boardDirectory,
            ...fieldBoardMembers,
            ...directBoardMembers,
            ...directProjectMembers,
            ...detailMembers,
            ...directDetailMembers,
            ...assignedMembers,
            ...projectMembers,
        ]) {
            if (!member?.uid) continue;
            const normalized = member.MODEL_NAME === User.Model.MODEL_NAME ? member : User.Model.fromOne(member as any, false);
            members.set(normalized.uid, normalized);
        }
        return [...members.values()];
    }, [assignedMembers, boardMemberSnapshotFromContext, fetchedBoardMembers, boardDirectory, fieldBoardMembers, directBoardMembers, directProjectMembers, detailMembers, directDetailMembers, projectMembers]);
    const cardMemberUIDs = card.useField("member_uids");
    const activeWorkers = card.useField("active_workers") ?? [];
    const visibility = card.useField("visibility");
    const workerByUID = useMemo(() => new Map(activeWorkers.map((worker) => [worker.user_uid, worker])), [activeWorkers]);
    const validProjectMembers = useMemo(() => {
        const members = new Map(boardMembers.map((member) => [member.uid, member]));
        memberCandidates.forEach((member) => members.set(member.uid, member));
        return [...members.values()];
    }, [boardMembers, memberCandidates]);
    useEffect(() => {
        if (!memberPickerOpen || boardMembers.length === 0) return;
        setMemberCandidates((currentMembers) => {
            const members = new Map(currentMembers.map((member) => [member.uid, member]));
            boardMembers.forEach((member) => members.set(member.uid, member));
            return [...members.values()];
        });
    }, [boardMembers, memberPickerOpen]);
    useEffect(() => {
        if (!memberPickerOpen) return;
        const syncBoardMembers = () => {
            const liveMembers = typeof project.useForeignFieldArray === "function" ? project.useForeignFieldArray("all_members", [memberPickerOpen]) : [];
            if (liveMembers.length === 0) return;
            setMemberCandidates((currentMembers) => {
                const members = new Map(currentMembers.map((member) => [member.uid, member]));
                liveMembers.forEach((member) => members.set(member.uid, member));
                return [...members.values()];
            });
        };
        syncBoardMembers();
        const interval = window.setInterval(syncBoardMembers, 300);
        return () => window.clearInterval(interval);
    }, [memberPickerOpen, project]);

    const cardMembers = useMemo(
        () => validProjectMembers.filter((member) => cardMemberUIDs.includes(member.uid)),
        [validProjectMembers, cardMemberUIDs]
    );
    const helperMembers = useMemo(() => {
        const members = new Map<string, User.TModel>();
        for (const member of [
            ...boardMemberSnapshotFromContext,
            ...fetchedBoardMembers,
            ...boardDirectory,
            ...fieldBoardMembers,
            ...directBoardMembers,
            ...directProjectMembers,
            ...assignedMembers,
            ...memberCandidates,
            ...validProjectMembers,
        ]) {
            if (!member?.uid) continue;
            const normalized = member.MODEL_NAME === User.Model.MODEL_NAME ? member : User.Model.fromOne(member as any, false);
            members.set(normalized.uid, normalized);
        }
        return [...members.values()];
    }, [assignedMembers, boardMemberSnapshotFromContext, fetchedBoardMembers, boardDirectory, fieldBoardMembers, directBoardMembers, directProjectMembers, memberCandidates, validProjectMembers]);
    const activeWorkerMembers = useMemo(
        () => validProjectMembers.filter((member) => workerByUID.has(member.uid)),
        [validProjectMembers, workerByUID]
    );
    const groups = typeof currentUser.useForeignFieldArray === "function" ? currentUser.useForeignFieldArray("user_groups") : [];
    const { mutateAsync: updateCardAssignedUsersMutateAsync } = useUpdateCardAssignedUsers({ interceptToast: true });

    const { mutateAsync: addAssignedUser, isPending: assigningSelf } = useAddCardAssignedUser({ interceptToast: true });
    const notifyAssignment = (promise: Promise<unknown>) => {
        Toast.Add.promise(promise, {
            loading: t("common.Updating..."),
            error: (error) => {
                const messageRef = { message: "" };
                const { handle } = setupApiErrorHandler({}, messageRef);

                handle(error);
                return messageRef.message;
            },
            success: () => {
                return t("successes.Assigned members updated successfully.");
            },
        });
    };

    const onSave = async (items: User.TModel[]) => {
        notifyAssignment(
            updateCardAssignedUsersMutateAsync({
                project_uid: boardUID,
                card_uid: card.uid,
                assigned_users: items.map((item) => item.uid),
            })
        );
    };
    const canAssignSelf =
        canEditCard &&
        !isCardEditing &&
        !card.source_type &&
        validProjectMembers.some((member) => member.uid === currentUser.uid) &&
        !cardMemberUIDs.includes(currentUser.uid);
    const assignSelf = () => {
        if (!canAssignSelf || assigningSelf) return;
        notifyAssignment(
            addAssignedUser({ project_uid: boardUID, card_uid: card.uid, assignee_uid: currentUser.uid }).then((response) => {
                card.member_uids = response.member_uids;
            })
        );
    };

    if (visibility === "PRIVATE") return null;

    return (
        <div className="flex flex-wrap items-center gap-2">
            {canAssignSelf && (
                <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-7 px-2 text-xs"
                    disabled={assigningSelf}
                    aria-busy={assigningSelf}
                    onClick={assignSelf}
                >
                    {t("card.Assign to me")}
                </Button>
            )}
            <span data-member-candidate-count className="sr-only">{helperMembers.length}</span>
            <MultiSelectAssignee.Popover
                popoverButtonProps={{
                    size: "icon",
                    className: "size-8 lg:size-10",
                    title: t("card.Assign members"),
                    "aria-label": t("card.Assign members"),
                }}
                popoverContentProps={{
                    className: cn(
                        "max-w-[calc(100vw_-_theme(spacing.20))]",
                        "sm:max-w-[calc(theme(screens.sm)_-_theme(spacing.60))]",
                        "lg:max-w-[calc(theme(screens.md)_-_theme(spacing.60))]",
                        "min-w-[min(theme(spacing.20),100%)]"
                    ),
                    align: "start",
                }}
                onOpenChange={(open) => {
                    setMemberPickerOpen(open);
                    if (!open) setMemberSearch("");
                }}
                userAvatarListProps={{
                    groupByMembership: true,
                    maxVisible: 6,
                    size: { initial: "sm", lg: "default" },
                    spacing: "none",
                    listAlign: "start",
                    className: "space-x-1",
                }}
                addIconSize={{ initial: "4", lg: "6" }}
                canEdit={canEdit}
                saveOnChange
                save={onSave as TSaveHandler}
                allSelectables={validProjectMembers}
                selectedAssignees={cardMembers}
                tagContentProps={{
                    scope: {
                        projectUID,
                        cardUID: card.uid,
                    },
                }}
                originalAssignees={cardMembers}
                onSearchChange={setMemberSearch}
                createSearchKeywords={((item: User.TModel) => [item.email, item.firstname, item.lastname]) as IFormProps["createSearchKeywords"]}
                createLabel={((item: User.TModel) => `${item.firstname} ${item.lastname}`.trim()) as IFormProps["createLabel"]}
                placeholder={t("card.Select members...")}
                withUserGroups
                groups={groups}
                filterGroupUser={(item: User.TModel) => validProjectMembers.some((member) => member.uid === item.uid)}
                helperContent={
                    helperMembers.length > cardMembers.length ? (
                        <div className="flex flex-col gap-1 border-t border-base-300 pt-2" role="list" aria-label={t("card.Select members...")}>
                            {helperMembers
                                .filter((member) => !cardMemberUIDs.includes(member.uid))
                                .map((member) => (
                                    <Button
                                        key={member.uid}
                                        type="button"
                                        variant="ghost"
                                        size="sm"
                                        className="justify-start"
                                        role="listitem"
                                        onClick={() => onSave([...cardMembers, member])}
                                    >
                                        {`${member.firstname} ${member.lastname}`.trim() || member.email}
                                    </Button>
                                ))}
                        </div>
                    ) : null
                }
            />
            {memberPickerOpen && helperMembers.length > cardMembers.length && (
                <div className="flex flex-col gap-1 basis-full border-t border-base-300 pt-2" role="list" aria-label={t("card.Select members...")}>
                    {helperMembers
                        .filter((member) => !cardMemberUIDs.includes(member.uid))
                        .map((member) => (
                            <Button
                                key={`fallback-${member.uid}`}
                                type="button"
                                variant="ghost"
                                size="sm"
                                className="justify-start"
                                role="listitem"
                                onClick={() => onSave([...cardMembers, member])}
                            >
                                {`${member.firstname} ${member.lastname}`.trim() || member.email}
                            </Button>
                        ))}
                </div>
            )}
            {activeWorkerMembers.length > 0 && (
                <div role="group" className="flex flex-wrap items-center gap-2" aria-label={t("card.Checklist workers")}>
                    <span className="text-xs text-muted-foreground">{t("card.Checklist workers")}</span>
                    <UserAvatarList
                        userOrBots={activeWorkerMembers}
                        maxVisible={6}
                        size={{ initial: "sm", lg: "default" }}
                        spacing="none"
                        scope={{ projectUID: boardUID, cardUID: card.uid }}
                        renderAvatar={(member, avatar) => (
                            <BoardActiveWorkerAvatar
                                avatar={avatar}
                                worker={workerByUID.get(member.uid)}
                                startedLabel={t("card.Active work")}
                                pausedLabel={t("card.Paused work")}
                            />
                        )}
                    />
                </div>
            )}
        </div>
    );
});

export default BoardCardMemberList;
