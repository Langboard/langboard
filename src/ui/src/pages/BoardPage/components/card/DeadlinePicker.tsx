import Button from "@/components/base/Button";
import DateTimePicker from "@/components/base/DateTimePicker";
import IconComponent from "@/components/base/IconComponent";
import { cn } from "@/core/utils/ComponentUtils";
import { Utils } from "@langboard/core/utils";
import { useTranslation } from "react-i18next";

interface IDeadlinePickerProps {
    draftDeadline?: Date;
    isWaitingForSync: boolean;
    onChange: (date: Date | undefined) => void;
    onClear: () => void;
}

export default function DeadlinePicker({ draftDeadline, isWaitingForSync, onChange, onClear }: IDeadlinePickerProps) {
    const [t] = useTranslation();
    return (
        <>
            <DateTimePicker
                value={draftDeadline}
                disabled={isWaitingForSync}
                min={new Date(new Date().setMinutes(new Date().getMinutes() + 30))}
                onChange={onChange}
                timePicker={{
                    hour: true,
                    minute: true,
                    second: false,
                }}
                renderTrigger={() => (
                    <Button
                        type="button"
                        variant={draftDeadline ? "default" : "outline"}
                        className={cn("h-8 gap-2 px-3 lg:h-10", draftDeadline && "rounded-r-none")}
                        title={t("card.Set deadline")}
                        disabled={isWaitingForSync}
                    >
                        <IconComponent icon="calendar" size="4" />
                        {isWaitingForSync
                            ? t("common.Syncing draft...")
                            : draftDeadline
                              ? Utils.String.formatDateLocale(draftDeadline)
                              : t("card.Set deadline")}
                    </Button>
                )}
            />
            {draftDeadline && (
                <Button
                    type="button"
                    title={t("card.Remove deadline")}
                    aria-label={t("card.Remove deadline")}
                    variant="default"
                    className="h-8 gap-2 rounded-l-none border-l border-l-secondary/70 px-2 lg:h-10"
                    onClick={onClear}
                    disabled={isWaitingForSync}
                >
                    <IconComponent icon="trash-2" size="4" />
                </Button>
            )}
        </>
    );
}
