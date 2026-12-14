import Badge from "@/components/base/Badge";
import Box from "@/components/base/Box";
import Textarea from "@/components/base/Textarea";
import useFindSimilarCards from "@/controllers/api/board/useFindSimilarCards";
import { useBoardAddCard } from "@/core/providers/BoardAddCardProvider";
import { useBoard } from "@/core/providers/BoardProvider";
import { cn, measureTextAreaHeight } from "@/core/utils/ComponentUtils";
import { memo, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import {
    buildSimilarCardPath,
    navigateToSimilarCard,
    normalizeSimilarCardQuery,
    shouldFetchSimilarCards,
    shouldHandleSimilarCardClick,
    SIMILAR_CARDS_DEBOUNCE_MS,
} from "./similarCardNavigation";

const BoardColumnAddCard = memo(() => {
    const { project, currentUser, members, navigateWithFilters } = useBoard();
    const {
        isEditing,
        setIsEditing,
        isValidating,
        changeMode,
        scrollToBottom,
        canWrite,
        privateDefault,
        approverUIDs,
        setApproverUIDs,
        textareaRef,
        disableChangeModeAttr,
        titleDraft,
        saveTitleDraft,
        description,
        saveDescriptionDraft,
    } = useBoardAddCard();
    const [t] = useTranslation();
    const [height, setHeight] = useState(0);
    const [debouncedDraft, setDebouncedDraft] = useState({ title: "", description: "" });

    useEffect(() => {
        if (!shouldFetchSimilarCards(isEditing, canWrite, titleDraft)) {
            setDebouncedDraft({ title: "", description: "" });
            return;
        }
        const normalizedTitle = normalizeSimilarCardQuery(titleDraft);
        const timer = window.setTimeout(() => {
            setDebouncedDraft({ title: normalizedTitle, description });
        }, SIMILAR_CARDS_DEBOUNCE_MS);
        return () => window.clearTimeout(timer);
    }, [isEditing, canWrite, titleDraft, description]);

    const similarCardsQuery = useFindSimilarCards({
        projectUID: project.uid,
        query: debouncedDraft.title,
        description: debouncedDraft.description,
        limit: 5,
        enabled: isEditing && canWrite && !isValidating && shouldFetchSimilarCards(isEditing, canWrite, debouncedDraft.title),
        actorKey: currentUser.uid,
    });
    const similarCards = similarCardsQuery.data ?? [];

    return (
        <>
            {!isEditing || !canWrite ? (
                <></>
            ) : (
                <Box
                    mt="1.5"
                    py="1"
                    pl="2"
                    pr="1"
                    rounded="md"
                    mb="-2.5"
                    className="bg-secondary/70"
                    {...{ [disableChangeModeAttr]: true }}
                    onClick={(e) => {
                        if ((e.target as HTMLElement) === e.currentTarget) {
                            textareaRef.current?.focus();
                        }
                    }}
                >
                    <Textarea
                        ref={textareaRef}
                        className={cn(
                            "max-h-28 min-h-12 resize-none break-all border-none bg-transparent p-0 scrollbar-hide",
                            "focus-visible:shadow-none focus-visible:ring-transparent focus-visible:ring-offset-transparent"
                        )}
                        style={{ height }}
                        aria-label={t("board.Enter a title")}
                        placeholder={t("board.Enter a title")}
                        disabled={isValidating}
                        onChange={(event) => {
                            saveTitleDraft(event.currentTarget.value);
                            setHeight(measureTextAreaHeight(textareaRef.current!));
                            setTimeout(() => {
                                scrollToBottom();
                            }, 0);
                        }}
                        onKeyDown={(e) => {
                            if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                                e.preventDefault();
                                e.stopPropagation();
                                changeMode("view");
                                return;
                            }
                        }}
                    />
                    <details open={description.length > 0 || undefined} className="mt-1 text-sm">
                        <summary className="cursor-pointer py-1">{t("board.Description (optional)")}</summary>
                        <Textarea
                            aria-label={t("board.Description (optional)")}
                            placeholder={t("board.Enter a description (Markdown supported)")}
                            className="max-h-48 min-h-24 resize-none"
                            rows={4}
                            value={description}
                            disabled={isValidating}
                            onChange={(event) => saveDescriptionDraft(event.currentTarget.value)}
                        />
                    </details>
                    {!privateDefault && members.some((member) => member.uid !== currentUser.uid) && (
                        <fieldset className="mt-2 space-y-1 text-sm">
                            <legend>{t("card.decision.Additional approvers")}</legend>
                            <div className="flex flex-wrap gap-1">
                                {members
                                    .filter((member) => approverUIDs.includes(member.uid))
                                    .map((member) => (
                                        <button
                                            key={member.uid}
                                            type="button"
                                            className="rounded border px-2 py-1"
                                            disabled={isValidating}
                                            onClick={() => setApproverUIDs(approverUIDs.filter((uid) => uid !== member.uid))}
                                        >
                                            {member.firstname} {member.lastname} ×
                                        </button>
                                    ))}
                            </div>
                            <select
                                value=""
                                disabled={isValidating}
                                aria-label={t("card.decision.Additional approvers")}
                                className="rounded border bg-background px-2 py-1"
                                onChange={(event) => {
                                    if (event.target.value) setApproverUIDs([...approverUIDs, event.target.value]);
                                }}
                            >
                                <option value="">{t("board.columnApproval.Add")}</option>
                                {members
                                    .filter((member) => member.uid !== currentUser.uid && member.isValidUser() && !approverUIDs.includes(member.uid))
                                    .map((member) => (
                                        <option key={member.uid} value={member.uid}>
                                            {member.firstname} {member.lastname}
                                        </option>
                                    ))}
                            </select>
                        </fieldset>
                    )}
                    {similarCards.length > 0 && (
                        <div
                            data-similar-cards-banner
                            role="region"
                            aria-label={t("board.similarCards.heading")}
                            className="mt-2 rounded-md border border-border/70 bg-background/90 p-2 text-xs"
                        >
                            <div className="mb-1 flex items-center justify-between gap-2 font-medium text-muted-foreground">
                                <span>{t("board.similarCards.heading")}</span>
                                <span>{t("board.similarCards.count", { count: similarCards.length })}</span>
                            </div>
                            <ul className="space-y-1">
                                {similarCards.map((item) => {
                                    const href = buildSimilarCardPath(project.uid, item.uid);
                                    return (
                                        <li key={item.uid} className="min-w-0">
                                            <a
                                                href={href}
                                                data-similar-card-link={item.uid}
                                                className="flex min-w-0 flex-col gap-0.5 rounded px-1.5 py-1 text-left transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                                                onClick={(e) => {
                                                    if (!shouldHandleSimilarCardClick(e)) {
                                                        return;
                                                    }
                                                    e.preventDefault();
                                                    e.stopPropagation();
                                                    navigateToSimilarCard({
                                                        projectUID: project.uid,
                                                        cardUID: item.uid,
                                                        cancelEdit: () => setIsEditing(false),
                                                        navigate: (path) => navigateWithFilters(path),
                                                    });
                                                }}
                                            >
                                                <span className="line-clamp-2 break-words font-medium text-foreground">{item.title}</span>
                                                <span className="flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
                                                    <Badge variant="outline" className="px-1.5 py-0 text-[10px] font-normal">
                                                        {item.column_name}
                                                    </Badge>
                                                    {item.is_archived && (
                                                        <Badge variant="secondary" className="px-1.5 py-0 text-[10px] font-normal">
                                                            {t("board.similarCards.archived")}
                                                        </Badge>
                                                    )}
                                                    {item.completed && (
                                                        <Badge variant="secondary" className="px-1.5 py-0 text-[10px] font-normal">
                                                            {t("board.similarCards.completed")}
                                                        </Badge>
                                                    )}
                                                </span>
                                            </a>
                                        </li>
                                    );
                                })}
                            </ul>
                        </div>
                    )}
                </Box>
            )}
        </>
    );
});
BoardColumnAddCard.displayName = "Board.ColumnAddCard";

export default BoardColumnAddCard;
