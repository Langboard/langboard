"use client";

import * as LabelPrimitive from "@radix-ui/react-label";
import * as React from "react";
import { type VariantProps, tv } from "tailwind-variants";
import { BoxVariants } from "@/components/base/Box";
import { extractVariantProps } from "@/core/utils/VariantUtils";
import { cn } from "@/core/utils/ComponentUtils";

export const LabelVariants = tv(
    {
        base: "text-sm font-medium leading-none peer-disabled:cursor-not-allowed peer-disabled:opacity-70",
        extend: BoxVariants,
    },
    {
        responsiveVariants: true,
    }
);

const Label = React.forwardRef<
    React.ComponentRef<typeof LabelPrimitive.Root>,
    React.ComponentPropsWithoutRef<typeof LabelPrimitive.Root> & VariantProps<typeof LabelVariants>
>(({ className, children, ...props }, ref) => {
    const variants = extractVariantProps(LabelVariants, props);
    return (
        <LabelPrimitive.Root ref={ref} className={cn(LabelVariants({ ...variants }), className)} {...props}>
            {children}
        </LabelPrimitive.Root>
    );
});
Label.displayName = LabelPrimitive.Root.displayName;

export default Label;
