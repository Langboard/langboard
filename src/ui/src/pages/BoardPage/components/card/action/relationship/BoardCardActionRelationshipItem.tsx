import CardCompactLabels from "@/components/LabelBadge/CardCompactLabels";
import Button from "@/components/base/Button";
import Flex from "@/components/base/Flex";
import { usePageNavigateRef } from "@/core/hooks/usePageNavigate";
import { GlobalRelationshipType, ProjectCard, ProjectCardRelationship } from "@/core/models";
import { useBoardCard } from "@/core/providers/BoardCardProvider";
import { ROUTES } from "@/core/routing/constants";
import { memo } from "react";
import { useTranslation } from "react-i18next";

export interface IBoardCardActionRelationshipItemProps {
    type: ProjectCardRelationship.TRelationship;
    relationship: ProjectCardRelationship.TModel;
}

const BoardCardActionRelationshipItem = memo(({ type, relationship }: IBoardCardActionRelationshipItemProps) => {
    const { projectUID } = useBoardCard();
    const [t] = useTranslation();
    const targetCardUID = type === "parents" ? relationship.parent_card_uid : relationship.child_card_uid;
    const targetCard = ProjectCard.Model.useModel(targetCardUID);
    const relationshipType = GlobalRelationshipType.Model.useModel(relationship.relationship_type_uid);
    if (!targetCard || targetCard.project_uid !== projectUID || !relationshipType) {
        return <span className="border-b p-2 text-muted-foreground">{t("card.Could not load card")}</span>;
    }
    return <LoadedRelationship type={type} targetCard={targetCard} relationshipType={relationshipType} />;
});

function LoadedRelationship({
    type,
    targetCard,
    relationshipType,
}: {
    type: ProjectCardRelationship.TRelationship;
    targetCard: ProjectCard.TModel;
    relationshipType: GlobalRelationshipType.TModel;
}) {
    const navigate = usePageNavigateRef();
    const { projectUID } = useBoardCard();
    const isParent = type === "parents";
    const targetCardTitle = targetCard.useField("title");
    const name = relationshipType.useField(isParent ? "parent_name" : "child_name");

    const toRelatedCard = () => {
        navigate(ROUTES.BOARD.CARD(projectUID, targetCard.uid));
    };

    return (
        <Flex items="center" gap="1" className="min-w-0 border-b">
            <Button
                type="button"
                variant="ghost"
                title={`${name} > ${targetCardTitle}`}
                className="min-w-0 flex-1 justify-start rounded-none p-0"
                onClick={toRelatedCard}
            >
                <Flex items="center" gap="2" py="1" px="2" className="truncate">
                    <span>{name}</span>
                    <span className="text-muted-foreground">&gt;</span>
                    <span className="truncate">{targetCardTitle}</span>
                </Flex>
            </Button>
            <CardCompactLabels card={targetCard} />
        </Flex>
    );
}

export default BoardCardActionRelationshipItem;
