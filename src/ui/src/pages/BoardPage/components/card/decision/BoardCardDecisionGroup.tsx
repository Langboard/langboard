import Button from "@/components/base/Button";
import IconComponent from "@/components/base/IconComponent";
import { cn } from "@/core/utils/ComponentUtils";
import { useTranslation } from "react-i18next";
import BoardCardApprovers from "./BoardCardApprovers";
import { useDecisions } from "./DecisionContext";
import DecisionGate from "./DecisionGate";
import DecisionView, { DecisionStatus } from "./DecisionView";

export default function BoardCardDecisionGroup({ allowAdditionalApprovers = false }: { allowAdditionalApprovers?: boolean }) {
    const [t] = useTranslation();
    const { page, locked, next, previous, hasPrevious, reload } = useDecisions();
    const items = page?.items ?? [];
    const approvers = allowAdditionalApprovers ? <BoardCardApprovers /> : null;
    if (!items.length && !hasPrevious) return allowAdditionalApprovers ? <BoardCardApprovers standalone /> : null;

    return (
        <section
            aria-label={t("card.decision.Decisions")}
            className="min-w-0 overflow-hidden rounded-xl border bg-card text-card-foreground shadow-sm"
            data-card-outline-section="decisions"
        >
            <details
                className="group/widget"
                open={items.some((decision) => decision.source_kind === "column_approval" && decision.state === "pending") || undefined}
            >
                <summary
                    className={cn(
                        "flex cursor-pointer list-none items-center gap-3 p-3 [&::-webkit-details-marker]:hidden",
                        "bg-muted/35 hover:bg-muted/60"
                    )}
                >
                    <span className="grid size-9 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
                        <IconComponent icon="clipboard-check" size="5" aria-hidden="true" />
                    </span>
                    <span className="min-w-0 flex-1 font-semibold">{t("card.decision.Decisions")}</span>
                    <span className="rounded-full bg-muted px-2 py-0.5 text-xs tabular-nums text-muted-foreground">{items.length}</span>
                    <IconComponent icon="chevron-down" size="4" className="text-muted-foreground group-open/widget:rotate-180" aria-hidden="true" />
                </summary>
                <div className="space-y-3 border-t p-3 sm:p-4">
                    {approvers}
                    <DecisionStatus />
                    <div className="flex justify-end">
                        <Button
                            type="button"
                            size="icon"
                            variant="ghost"
                            disabled={locked}
                            onClick={reload}
                            aria-label={t("card.decision.Refresh")}
                            title={t("card.decision.Refresh")}
                        >
                            <IconComponent icon="refresh-cw" size="4" aria-hidden="true" />
                        </Button>
                    </div>
                    {items.map((decision) => (
                        <DecisionView key={decision.uid} decision={decision} />
                    ))}
                    {items.every((decision) => decision.source_kind === "column_approval") ? (
                        <details className="text-sm text-muted-foreground">
                            <summary className="cursor-pointer">{t("card.decision.Stage gates")}</summary>
                            <DecisionGate />
                        </details>
                    ) : (
                        <DecisionGate />
                    )}
                    {(hasPrevious || page?.next_cursor) && (
                        <nav aria-label={t("card.decision.Decision pages")} className="flex flex-wrap gap-2">
                            <Button size="sm" variant="outline" disabled={locked || !hasPrevious} onClick={previous}>
                                {t("card.decision.Previous")}
                            </Button>
                            <Button size="sm" variant="outline" disabled={locked || !page?.next_cursor} onClick={next}>
                                {t("card.decision.Next")}
                            </Button>
                        </nav>
                    )}
                </div>
            </details>
        </section>
    );
}
