import Tooltip from "@/components/base/Tooltip";
import useUpdateDateDistance from "@/core/hooks/useUpdateDateDistance";
import { Utils } from "@langboard/core/utils";

export type TDateDistanceProps = {
    date: Date | string | number | null | undefined;
    tooltipRootProps?: React.ComponentPropsWithoutRef<typeof Tooltip.Root>;
    tooltipContentProps?: React.ComponentPropsWithoutRef<typeof Tooltip.Content>;
} & React.ComponentPropsWithoutRef<"span">;

function resolveValidDate(value: Date | string | number | null | undefined): Date | undefined {
    if (value instanceof Date) return Number.isNaN(value.getTime()) ? undefined : value;
    if (typeof value === "string" || typeof value === "number") {
        const parsed = new Date(value);
        return Number.isNaN(parsed.getTime()) ? undefined : parsed;
    }
    return undefined;
}

const DateDistance = ({ date, tooltipRootProps, tooltipContentProps, ...props }: TDateDistanceProps): React.JSX.Element | null => {
    const validDate = resolveValidDate(date);
    const distance = useUpdateDateDistance(validDate);
    if (!validDate) {
        return <span {...props}>—</span>;
    }
    let rawDateString = "";
    try {
        rawDateString = Utils.String.formatDateLocale(validDate);
    } catch {
        rawDateString = distance;
    }

    return (
        <Tooltip.Root {...tooltipRootProps}>
            <Tooltip.Trigger asChild>
                <span {...props}>{distance}</span>
            </Tooltip.Trigger>
            <Tooltip.Content {...tooltipContentProps}>{rawDateString}</Tooltip.Content>
        </Tooltip.Root>
    );
};

export default DateDistance;
