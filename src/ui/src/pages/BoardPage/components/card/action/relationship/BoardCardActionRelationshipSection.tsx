import Box from "@/components/base/Box";
import Button from "@/components/base/Button";
import Flex from "@/components/base/Flex";
import Toast from "@/components/base/Toast";
import usePatchCardRelationships, { MAX_GRAPH_EDGE_CHANGES } from "@/controllers/api/card/usePatchCardRelationships";
import useUpdateCardRelationships from "@/controllers/api/card/useUpdateCardRelationships";
import { createApiErrorMessageHandler } from "@/core/helpers/setupApiErrorHandler";
import { ProjectCard, ProjectCardRelationship, ProjectColumn } from "@/core/models";
import { useBoardCard } from "@/core/providers/BoardCardProvider";
import { useBoardController } from "@/core/providers/BoardController";
import BoardCardActionRelationshipList from "@/pages/BoardPage/components/card/action/relationship/BoardCardActionRelationshipList";
import { useTranslation } from "react-i18next";

interface IBoardCardActionRelationshipSectionProps {
    type: ProjectCardRelationship.TRelationship;
    relationships: ProjectCardRelationship.TModel[];
    onOpenChange: (open: boolean) => void;
    isValidating: boolean;
    onValidatingChange: (pending: boolean) => void;
}

const isArchived = (card: ProjectCard.TModel) =>
    card.archived_at ||
    card.work_state?.lifecycle === "archived" ||
    (card.project_column_uid && ProjectColumn.Model.getModel(card.project_column_uid)?.is_archive);

function BoardCardActionRelationshipSection({
    type,
    relationships,
    onOpenChange,
    isValidating,
    onValidatingChange,
}: IBoardCardActionRelationshipSectionProps) {
    const { disabledCardSelectionUIDsRef, startCardSelection, filterRelationships } = useBoardController();
    const { projectUID, card } = useBoardCard();
    const { mutateAsync: patchRelationships } = usePatchCardRelationships({ interceptToast: true });
    const { mutateAsync: updateRelationships } = useUpdateCardRelationships({ interceptToast: true });
    const [t] = useTranslation();
    const isParent = type === "parents";

    const saveRelationship = (initial: [string, string][], selections: [string, string][]) => {
        onOpenChange(true);
        const previous = new Map(initial);
        const selected = new Map(selections);
        const additions = selections.filter(([uid, kind]) => previous.get(uid) !== kind);
        const removesExisting = initial.some(([uid, kind]) => selected.get(uid) !== kind);
        if (selected.size !== selections.length || selected.has(card.uid)) {
            Toast.Add.error(t("errors.requests.VA0000"));
            return;
        }
        if (!additions.length && !removesExisting) return;
        for (const [uid] of additions) {
            const target = ProjectCard.Model.getModel(uid);
            if (!target || target.project_uid !== projectUID || target.source_type) {
                Toast.Add.error(t("common.Action unavailable"));
                return;
            }
            if (isArchived(card) || isArchived(target)) {
                Toast.Add.error(t("card.Work state archived"));
                return;
            }
        }

        onValidatingChange(true);
        // Adding a link must not resubmit unrelated legacy or off-board endpoints.
        // Keep the existing bulk editor for replacements, removals and oversized batches.
        const anchor = { project_uid: projectUID, card_uid: card.uid };
        const promise =
            !removesExisting && additions.length <= MAX_GRAPH_EDGE_CHANGES
                ? patchRelationships({
                      ...anchor,
                      add_edges: additions.map(([uid, relationship_type_uid]) => ({
                          parent_ref: isParent ? uid : card.uid,
                          child_ref: isParent ? card.uid : uid,
                          relationship_type_uid,
                      })),
                  })
                : updateRelationships({ ...anchor, is_parent: isParent, relationships: selections });

        Toast.Add.promise(promise, {
            loading: t("common.Updating..."),
            error: createApiErrorMessageHandler(),
            success: () => {
                return t("successes.Relationships updated successfully.");
            },
            finally: () => {
                onValidatingChange(false);
            },
        });
    };

    const selectRelationship = () => {
        const initialSelections = filterRelationships(card.uid, relationships, isParent).map(
            (relationship) =>
                [isParent ? relationship.parent_card_uid : relationship.child_card_uid, relationship.relationship_type_uid] satisfies [string, string]
        );

        onOpenChange(false);
        // Reverse composition/reference edges are valid; the server rejects only blocks cycles.
        disabledCardSelectionUIDsRef.current = [card.uid];
        startCardSelection({
            type,
            currentUID: card.uid,
            initialSelections,
            saveCallback: (selections) => saveRelationship(initialSelections, selections),
            cancelCallback: () => onOpenChange(true),
        });
    };

    const title = t(`card.${type === "parents" ? "Parent" : "Child"} cards`);

    return (
        <section aria-label={title}>
            <Box textSize="sm" weight="semibold" mb="2">
                {title}
            </Box>
            <BoardCardActionRelationshipList type={type} relationships={relationships} />
            <Flex items="center" justify="end" gap="1" mt="2">
                <Button type="button" size="sm" disabled={isValidating} onClick={selectRelationship}>
                    {t("card.Select cards")}
                </Button>
            </Flex>
        </section>
    );
}

export default BoardCardActionRelationshipSection;
