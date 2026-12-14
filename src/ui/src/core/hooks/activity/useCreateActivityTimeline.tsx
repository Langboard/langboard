/* eslint-disable @typescript-eslint/no-explicit-any */
import Avatar from "@/components/base/Avatar";
import Badge from "@/components/base/Badge";
import Box from "@/components/base/Box";
import Button from "@/components/base/Button";
import Flex from "@/components/base/Flex";
import IconComponent from "@/components/base/IconComponent";
import Skeleton from "@/components/base/Skeleton";
import Toast from "@/components/base/Toast";
import Tooltip from "@/components/base/Tooltip";
import DateDistance from "@/components/DateDistance";
import UserAvatar from "@/components/UserAvatar";
import useChangeCardDetails from "@/controllers/api/card/useChangeCardDetails";
import setupApiErrorHandler from "@/core/helpers/setupApiErrorHandler";
import SourceCardLink from "@/core/hooks/activity/cardProvenance/SourceCardLink";
import { resolveActivityChannelKey, resolveDescriptionRestoreTarget } from "@/core/hooks/activity/descriptionActivityPolicy";
import { EProjectActivityType } from "@/core/models/activities/enum.type";
import { usePageNavigateRef } from "@/core/hooks/usePageNavigate";
import { ActivityModel, AuthUser, Project, ProjectCard } from "@/core/models";
import { IBotInActivityHistory, IChangesInActivityHistory, IUserInActivityHistory } from "@/core/models/activities/base.type";
import { IProjectActivityHistory } from "@/core/models/activities/project.activity.type";
import { IProjectCardActivityHistory } from "@/core/models/activities/project.card.activity.type";
import { IProjectCardAttachmentActivityHistory } from "@/core/models/activities/project.card.attachment.activity.type";
import { IProjectCardCheckitemActivityHistory } from "@/core/models/activities/project.card.checkitem.activity.type";
import { IProjectCardChecklistActivityHistory } from "@/core/models/activities/project.card.checklist.activity.type";
import { IProjectColumnActivityHistory } from "@/core/models/activities/project.column.activity.type";
import { IProjectLabelActivityHistory } from "@/core/models/activities/project.label.activity.type";
import { IProjectWikiActivityHistory } from "@/core/models/activities/project.wiki.activity.type";
import { ROUTES } from "@/core/routing/constants";
import { cn } from "@/core/utils/ComponentUtils";
import { EHttpStatus } from "@langboard/core/enums";
import { Utils } from "@langboard/core/utils";
import { isAxiosError } from "axios";
import { cloneDeep } from "lodash";
import React from "react";
import { Trans, useTranslation } from "react-i18next";

const CollapsibleVersionHistoryPlate = React.lazy(() =>
    import("@/components/Editor/version-history-plate").then((module) => ({ default: module.CollapsibleVersionHistoryPlate }))
);

export type TActivityViewType = "user" | "default";

export interface IActivityTimelineProps {
    activity: ActivityModel.TModel | ActivityModel.TActivity;
    references?: ActivityModel.TModel["references"];
}

interface IBaseActivityComponentProps {
    references: ActivityModel.TModel["references"];
}

const useCreateActivityTimeline = (currentUser: AuthUser.TModel, viewType: TActivityViewType = "default") => {
    const [t] = useTranslation();
    const navigate = usePageNavigateRef();
    const isThirdView = viewType !== "user";

    const SkeletonActivity = React.memo(({ ref }: { ref?: React.Ref<HTMLDivElement> }) => (
        <Flex direction="col" gap="1" p="2" ref={ref}>
            <Flex items="start" gap="1">
                {isThirdView && <Skeleton size="8" rounded="full" />}
                <Skeleton h="6" mt="1" className="w-3/5 md:w-2/5" />
            </Flex>
            <Flex items="center" justify="end">
                <Skeleton as="span" h="5" w="32" />
            </Flex>
        </Flex>
    ));

    const ActivityTimeline = React.memo(({ activity, references }: IActivityTimelineProps) => {
        const activityType = activity.activity_type;
        const activityHistory = activity.activity_history;
        const isProvenance = activityType === EProjectActivityType.CardLinked || activityType === EProjectActivityType.CardCloned;
        const refer = activity.refer;

        if (refer) {
            return <ActivityTimeline activity={refer} references={activity.references} />;
        }

        const activityReferences = cloneDeep({ ...(references ?? {}) });
        let i18nKey;
        if (activity.filterable_map.user) {
            i18nKey = `activity.user.${activityType}.${viewType}`;
        } else if (activity.filterable_map.project) {
            i18nKey = `activity.project.${activityType}.${viewType}`;
        }

        Object.entries(activity.filterable_map).forEach(([key, value]) => {
            if (!activityReferences[key]) {
                activityReferences[key] = {};
            }

            activityReferences[key].uid = value;
        });

        const channelKey = resolveActivityChannelKey("channel" in activityHistory ? activityHistory.channel : undefined);

        return (
            <Flex direction="col" gap="1" rounded="md" border p="2">
                <Flex items="start" gap="1">
                    {isThirdView && (
                        <Box>
                            <UserOrBotComponent userOrBot={activityHistory.recorder} onlyAvatar />
                        </Box>
                    )}
                    <Box pt="1" className="break-words leading-6">
                        <Trans
                            i18nKey={i18nKey}
                            values={isProvenance ? {} : activityHistory}
                            components={
                                isProvenance
                                    ? {
                                          Recorder: <UserOrBotComponent userOrBot={activityHistory.recorder} onlyName />,
                                          SourceCard: (
                                              <SourceCardLink
                                                  source={"source" in activityHistory ? activityHistory.source : undefined}
                                                  label={t("activity.Source card")}
                                                  navigate={navigate}
                                              />
                                          ),
                                      }
                                    : createComponents(activityHistory, activityReferences)
                            }
                        />
                        {channelKey && (
                            <Badge
                                variant="outline"
                                data-activity-channel={activityHistory.channel}
                                className="ml-1.5 align-middle text-[11px]"
                            >
                                {t(channelKey)}
                            </Badge>
                        )}
                    </Box>
                </Flex>
                {!isProvenance && <DiffView history={activityHistory} references={activityReferences} />}
                <Box textSize="sm" className="text-right text-muted-foreground">
                    <DateDistance date={activity.created_at} />
                </Box>
            </Flex>
        );
    });
    ActivityTimeline.displayName = "ActivityTimeline";

    const createComponents = (history: any, references: IActivityTimelineProps["references"]): Record<string, React.ReactElement> => {
        const components: Record<string, React.ReactElement> = {};
        Object.entries(history).forEach(([key, value]) => {
            switch (key) {
                case "recorder":
                    components.Recorder = <UserOrBotComponent userOrBot={value} onlyName />;
                    break;
                case "project":
                    components.Project = <ProjectComponent project={value} references={{ ...history, ...references }} />;
                    break;
                case "project_column":
                case "column":
                    components.Column = <ProjectColumnComponent column={value} references={{ ...history, ...references }} />;
                    break;
                case "from_column":
                    components.FromColumn = <ProjectColumnComponent column={value} references={{ ...history, ...references }} />;
                    break;
                case "label":
                    components.Label = <ProjectLabelComponent label={value} references={{ ...history, ...references }} />;
                    break;
                case "project_wiki":
                case "wiki":
                    components.Wiki = <ProjectWikiComponent wiki={value} references={{ ...history, ...references }} />;
                    break;
                case "card":
                    components.Card = <ProjectCardComponent card={value} references={{ ...history, ...references }} />;
                    break;
                case "attachment":
                    components.Attachment = <ProjectCardAttachmentComponent attachment={value} references={{ ...history, ...references }} />;
                    break;
                case "checklist":
                    components.Checklist = <ProjectCardChecklistComponent checklist={value} references={{ ...history, ...references }} />;
                    break;
                case "checkitem":
                    components.Checkitem = <ProjectCardCheckitemComponent checkitem={value} references={{ ...history, ...references }} />;
                    break;
                case "cardified_card":
                    components.CardifiedCard = (
                        <ProjectCardComponent
                            card={value}
                            references={{
                                ...history,
                                ...references,
                                card: {
                                    uid: value.uid,
                                    title: history.checkitem.title,
                                } as ProjectCard.Interface,
                            }}
                        />
                    );
                    break;
                case "bot":
                    components.Bot = <UserOrBotComponent userOrBot={value} />;
                    break;
            }
        });

        return components;
    };

    const UserOrBotComponent = ({
        userOrBot,
        onlyName = false,
        onlyAvatar = false,
    }: {
        userOrBot: IBotInActivityHistory | IUserInActivityHistory;
        onlyName?: bool;
        onlyAvatar?: bool;
    }) => {
        let initials;
        let fallback;
        let names;
        switch (userOrBot.type) {
            case "bot":
                fallback = <IconComponent icon="bot" className="size-[80%]" />;
                initials = Utils.String.getInitials(userOrBot.name, "");
                names = userOrBot.name;
                break;
            case "unknown": {
                fallback = <IconComponent icon="user" className="size-[80%]" />;
                initials = Utils.String.getInitials(userOrBot.firstname ?? "", userOrBot.lastname ?? "");
                names = `${userOrBot.firstname ?? ""} ${userOrBot.lastname ?? ""}`.trim() || t("common.Unknown User");
                break;
            }
            case "user":
                fallback = initials = Utils.String.getInitials(userOrBot.firstname, userOrBot.lastname);
                names = `${userOrBot.firstname} ${userOrBot.lastname}`;
                break;
        }

        const [bgColor, textColor] = new Utils.Color.Generator(initials).generateAvatarColor();

        const styles: Record<string, string> = {
            "--avatar-bg": bgColor,
            "--avatar-text-color": textColor,
        };

        const avatarFallbackClassNames = "bg-[--avatar-bg] font-semibold text-[--avatar-text-color]";

        const avatar = (
            <Tooltip.Root>
                <Tooltip.Trigger asChild>
                    <Avatar.Root size="sm" className={cn(UserAvatar.TriggerVariants({ hoverable: true }), "cursor-default")}>
                        <Avatar.Image src={userOrBot.avatar} />
                        <Avatar.Fallback className={avatarFallbackClassNames} style={styles}>
                            {fallback}
                        </Avatar.Fallback>
                    </Avatar.Root>
                </Tooltip.Trigger>
                <Tooltip.Content side="bottom">{names}</Tooltip.Content>
            </Tooltip.Root>
        );

        const nameComp = (
            <Box as="span" weight="semibold">
                {names}
            </Box>
        );

        if (onlyAvatar) {
            return avatar;
        }

        if (onlyName) {
            return nameComp;
        }

        return (
            <Flex inline items="center" gap="1" position="relative">
                <Box position="absolute">{avatar}</Box>
                <Box ml="9">{nameComp}</Box>
            </Flex>
        );
    };

    const DescriptionRestoreForCard = ({
        projectUID,
        cardUID,
        cardModel,
        projectModel,
        isProjectDeleted,
        isCardDeleted,
        beforeValue,
    }: {
        projectUID: string;
        cardUID: string;
        cardModel: ProjectCard.TModel;
        projectModel?: Project.TModel;
        isProjectDeleted?: boolean;
        isCardDeleted?: boolean;
        beforeValue: unknown;
    }) => {
        const description = cardModel.useField("description");
        const archivedAt = cardModel.useField("archived_at");
        const sourceType = cardModel.useField("source_type");
        const linkedResource = cardModel.useField("linked_resource");
        const cardActions = cardModel.useField("current_auth_role_actions");
        const [projectActions, setProjectActions] = React.useState(() => projectModel?.current_auth_role_actions);
        const [isConfirming, setIsConfirming] = React.useState(false);
        const [isRestoring, setIsRestoring] = React.useState(false);
        const { mutateAsync: changeCardDetailsMutateAsync } = useChangeCardDetails({ interceptToast: true });

        React.useEffect(() => {
            setProjectActions(projectModel?.current_auth_role_actions);
            return projectModel?.subscribeFields(["current_auth_role_actions"], () => {
                setProjectActions(projectModel.current_auth_role_actions);
            });
        }, [projectModel]);

        const target = resolveDescriptionRestoreTarget({
            projectUID,
            cardUID,
            isProjectDeleted,
            isCardDeleted,
            beforeValue,
            cardModel: {
                archived_at: archivedAt,
                source_type: sourceType,
                linked_resource: linkedResource,
                description,
                current_auth_role_actions: cardActions,
            },
            projectRoleActions: projectActions,
        });

        if (!target) {
            return null;
        }

        const handleConfirmRestore = async () => {
            if (isRestoring) {
                return;
            }
            setIsRestoring(true);
            try {
                const committed = await changeCardDetailsMutateAsync({
                    project_uid: target.projectUID,
                    card_uid: target.cardUID,
                    description: {
                        ...(description ?? {}),
                        content: target.beforeContent,
                    },
                    expected_description: target.currentDescription,
                });
                cardModel.applyDescriptionSnapshot(committed);
                Toast.Add.success(t("activity.descriptionRestore.success"));
                setIsConfirming(false);
            } catch (error) {
                if (isAxiosError(error) && error.response?.status === EHttpStatus.HTTP_409_CONFLICT) {
                    Toast.Add.error(t("activity.descriptionRestore.conflict"));
                } else {
                    const messageRef = { message: "" };
                    const { handle } = setupApiErrorHandler({}, messageRef);
                    handle(error);
                    Toast.Add.error(messageRef.message || t("errors.Internal server error"));
                }
                setIsConfirming(false);
            } finally {
                setIsRestoring(false);
            }
        };

        if (isConfirming) {
            return (
                <Flex items="center" justify="end" gap="2" data-restore-description-confirm className="pt-1 text-xs">
                    <span className="text-muted-foreground">{t("activity.descriptionRestore.confirm")}</span>
                    <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className="h-7 px-2 text-xs"
                        disabled={isRestoring}
                        onClick={() => setIsConfirming(false)}
                    >
                        {t("common.Cancel")}
                    </Button>
                    <Button
                        type="button"
                        variant="default"
                        size="sm"
                        className="h-7 px-2 text-xs"
                        disabled={isRestoring}
                        onClick={handleConfirmRestore}
                    >
                        {t("activity.descriptionRestore.confirmAction")}
                    </Button>
                </Flex>
            );
        }

        return (
            <Flex justify="end" className="pt-1">
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    data-restore-description-trigger
                    className="h-7 gap-1 px-2 text-xs"
                    onClick={() => setIsConfirming(true)}
                >
                    <IconComponent icon="rotate-ccw" size="3.5" />
                    {t("activity.descriptionRestore.restore")}
                </Button>
            </Flex>
        );
    };

    const DescriptionRestoreControl = ({
        projectUID,
        cardUID,
        isProjectDeleted,
        isCardDeleted,
        beforeValue,
    }: {
        projectUID?: string;
        cardUID?: string;
        isProjectDeleted?: boolean;
        isCardDeleted?: boolean;
        beforeValue: unknown;
    }) => {
        const cardModel = ProjectCard.Model.useModel(cardUID ?? "", [cardUID]);
        const projectModel = Project.Model.useModel(projectUID ?? "", [projectUID]);

        if (!projectUID || !cardUID || !cardModel || isProjectDeleted || isCardDeleted) {
            return null;
        }

        return (
            <DescriptionRestoreForCard
                projectUID={projectUID}
                cardUID={cardUID}
                cardModel={cardModel}
                projectModel={projectModel}
                isProjectDeleted={isProjectDeleted}
                isCardDeleted={isCardDeleted}
                beforeValue={beforeValue}
            />
        );
    };

    const DiffView = ({ history, references }: { history: any; references?: IActivityTimelineProps["references"] }) => {
        const projectUID = history?.project?.uid ?? references?.project?.uid;
        const cardUID = history?.card?.uid ?? references?.card?.uid;
        const isProjectDeleted = Boolean(references?.project?.is_deleted);
        const isCardDeleted = Boolean(references?.card?.is_deleted);

        const elements = React.useMemo(() => {
            if (!history.changes) {
                return [];
            }

            const newElements: React.ReactNode[] = [];
            const changes: IChangesInActivityHistory["changes"] = history.changes;
            const beforeChanges = changes.before ?? {};
            const afterChanges = changes.after ?? {};
            const changedKeys = new Set([...Object.keys(beforeChanges), ...Object.keys(afterChanges)]);
            [...changedKeys].forEach((key) => {
                const before = beforeChanges[key];
                const after = afterChanges[key];

                if (before === after) {
                    return;
                }

                if (before?.type === "editor" || after?.type === "editor") {
                    const mentionables = [...(before?.mentionables ?? []), ...(after?.mentionables ?? [])];

                    newElements.push(
                        <Flex direction="col" gap="1" key={Utils.String.Token.shortUUID()}>
                            <React.Suspense fallback={<Skeleton h="20" className="w-full" />}>
                                <CollapsibleVersionHistoryPlate
                                    mentionables={mentionables}
                                    currentUser={currentUser}
                                    form={{
                                        project_uid: projectUID,
                                    }}
                                    oldValue={before}
                                    newValue={after}
                                />
                            </React.Suspense>
                            {key === "description" && (
                                <DescriptionRestoreControl
                                    projectUID={projectUID}
                                    cardUID={cardUID}
                                    isProjectDeleted={isProjectDeleted}
                                    isCardDeleted={isCardDeleted}
                                    beforeValue={before}
                                />
                            )}
                        </Flex>
                    );
                    return;
                }

                const i18nKey = `activity.changes.${key}`;
                let beforeElement;
                let afterElement;
                switch (key) {
                    case "title":
                    case "name":
                    case "project_type":
                    case "archive_visible_days":
                        beforeElement = <>{before}</>;
                        afterElement = <>{after}</>;
                        break;
                    case "next_action":
                        beforeElement = <>{before ?? t("card.No next action")}</>;
                        afterElement = <>{after ?? t("card.No next action")}</>;
                        break;
                    case "description":
                        beforeElement = <>{before ?? t("activity.changes.No description")}</>;
                        afterElement = <>{after ?? t("activity.changes.No description")}</>;
                        break;
                    case "ai_description":
                        beforeElement = <>{before ?? t("activity.changes.No AI summary")}</>;
                        afterElement = <>{after ?? t("activity.changes.No AI summary")}</>;
                        break;
                    case "content":
                        beforeElement = <>{before ?? t("activity.changes.No content")}</>;
                        afterElement = <>{after ?? t("activity.changes.No content")}</>;
                        break;
                    case "deadline_at":
                        beforeElement = <>{before ?? t("activity.changes.No deadline")}</>;
                        afterElement = <>{after ?? t("activity.changes.No deadline")}</>;
                        break;
                    case "color":
                        beforeElement = (
                            <ActivityBadge style={{ backgroundColor: before ?? "#000", color: Utils.Color.getTextColorFromHex(before ?? "#000") }}>
                                {changes.before?.name ?? history.label?.name ?? t("activity.changes.color")}
                            </ActivityBadge>
                        );
                        afterElement = (
                            <ActivityBadge style={{ backgroundColor: after ?? "#000", color: Utils.Color.getTextColorFromHex(after ?? "#000") }}>
                                {changes.after?.name ?? history.label?.name ?? t("activity.changes.color")}
                            </ActivityBadge>
                        );
                        break;
                    default:
                        return;
                }

                newElements.push(
                    <Flex direction="col" gap="1" key={Utils.String.Token.shortUUID()}>
                        <Flex items="center" gap="3">
                            <Box weight="semibold">{t(i18nKey)}</Box>
                            <Flex items="center" gap="2" maxW="full">
                                <span className="max-w-[calc(50%_-_theme(spacing.5))]">{beforeElement}</span>
                                <IconComponent icon="arrow-right" size="6" />
                                <span className="max-w-[calc(50%_-_theme(spacing.5))]">{afterElement}</span>
                            </Flex>
                        </Flex>
                        {key === "description" && (
                            <DescriptionRestoreControl
                                projectUID={projectUID}
                                cardUID={cardUID}
                                isProjectDeleted={isProjectDeleted}
                                isCardDeleted={isCardDeleted}
                                beforeValue={before}
                            />
                        )}
                    </Flex>
                );
            });
            return newElements;
        }, [history, projectUID, cardUID, isProjectDeleted, isCardDeleted]);

        if (!history.changes || !elements.length) {
            return null;
        }

        return (
            <Box px="3" py="2" ml={!isThirdView ? "0" : "9"} my="1" border rounded="md" className="bg-secondary/25">
                {elements}
            </Box>
        );
    };

    const ActivityBadge = ({ moveUrl, style, children }: { moveUrl?: string; style?: Record<string, any>; children: React.ReactNode }) => {
        return (
            <Box
                as="span"
                border
                rounded="md"
                px="2"
                py="0.5"
                textSize="sm"
                cursor={moveUrl ? "pointer" : "default"}
                className={cn("bg-muted text-muted-foreground", !!moveUrl && "transition-all hover:bg-primary hover:text-primary-foreground")}
                onClick={moveUrl ? () => navigate(moveUrl) : undefined}
                style={style}
            >
                {children}
            </Box>
        );
    };

    const ProjectComponent = ({ project, references }: IBaseActivityComponentProps & { project: IProjectActivityHistory["project"] }) => {
        const moveURL = references?.project?.is_deleted ? undefined : ROUTES.BOARD.MAIN(references!.project!.uid);
        return <ActivityBadge moveUrl={moveURL}>{project.title}</ActivityBadge>;
    };

    const ProjectColumnComponent = ({ column, references }: IBaseActivityComponentProps & { column: IProjectColumnActivityHistory["column"] }) => {
        const moveURL = references?.project?.is_deleted ? undefined : ROUTES.BOARD.MAIN(references!.project!.uid);
        return <ActivityBadge moveUrl={moveURL}>{column.name}</ActivityBadge>;
    };

    const ProjectLabelComponent = ({ label, references }: IBaseActivityComponentProps & { label: IProjectLabelActivityHistory["label"] }) => {
        const moveURL = references?.project?.is_deleted ? undefined : ROUTES.BOARD.MAIN(references!.project!.uid);
        return (
            <ActivityBadge
                moveUrl={moveURL}
                style={{
                    backgroundColor: label.color,
                    color: Utils.Color.getTextColorFromHex(label.color),
                }}
            >
                {label.name}
            </ActivityBadge>
        );
    };

    const ProjectWikiComponent = ({ wiki, references }: IBaseActivityComponentProps & { wiki: IProjectWikiActivityHistory["wiki"] }) => {
        const moveURL =
            references?.project?.is_deleted || references?.project_wiki?.is_deleted
                ? undefined
                : ROUTES.BOARD.WIKI_PAGE(references!.project!.uid, references!.project_wiki!.uid);
        return <ActivityBadge moveUrl={moveURL}>{wiki.title}</ActivityBadge>;
    };

    const ProjectCardComponent = ({ card, references }: IBaseActivityComponentProps & { card: IProjectCardActivityHistory["card"] }) => {
        const moveURL = references?.project?.is_deleted || references?.card?.is_deleted ? undefined : ROUTES.BOARD.MAIN(references!.project!.uid);
        return <ActivityBadge moveUrl={moveURL}>{card.title}</ActivityBadge>;
    };

    const ProjectCardAttachmentComponent = ({
        attachment,
        references,
    }: IBaseActivityComponentProps & { attachment: IProjectCardAttachmentActivityHistory["attachment"] }) => {
        const moveURL = references?.project?.is_deleted || references?.card?.is_deleted ? undefined : ROUTES.BOARD.MAIN(references!.project!.uid);
        return <ActivityBadge moveUrl={moveURL}>{attachment.name}</ActivityBadge>;
    };

    const ProjectCardChecklistComponent = ({
        checklist,
        references,
    }: IBaseActivityComponentProps & { checklist: IProjectCardChecklistActivityHistory["checklist"] }) => {
        const moveURL = references?.project?.is_deleted || references?.card?.is_deleted ? undefined : ROUTES.BOARD.MAIN(references!.project!.uid);
        return <ActivityBadge moveUrl={moveURL}>{checklist.title}</ActivityBadge>;
    };

    const ProjectCardCheckitemComponent = ({
        checkitem,
        references,
    }: IBaseActivityComponentProps & { checkitem: IProjectCardCheckitemActivityHistory["checkitem"] }) => {
        const moveURL = references?.project?.is_deleted || references?.card?.is_deleted ? undefined : ROUTES.BOARD.MAIN(references!.project!.uid);
        return <ActivityBadge moveUrl={moveURL}>{checkitem.title}</ActivityBadge>;
    };

    return { SkeletonActivity, ActivityTimeline };
};

export default useCreateActivityTimeline;
