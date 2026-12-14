import type { PlateElementProps } from "platejs/react";
import { PlateElement } from "platejs/react";
import type { SlateElementProps } from "platejs/static";
import { SlateElement } from "platejs/static";
import { useTranslation } from "react-i18next";
import IconComponent from "@/components/base/IconComponent";
import { secretReferenceHistoryHref } from "@/core/utils/SecretReferenceLink";
import { sanitizeSecretLabel, type TSecretReferenceElement } from "@/components/Editor/plugins/secret-reference-base";

function ReferenceLabel({ label }: { label?: string }) {
    const safeLabel = sanitizeSecretLabel(label);
    return (
        <>
            <IconComponent icon="lock-keyhole" size="3" />
            {safeLabel ? (
                <span className="font-mono text-[11px] font-medium text-foreground">{safeLabel}</span>
            ) : (
                <span aria-hidden="true">••••</span>
            )}
        </>
    );
}
const referenceClass =
    "inline-flex items-center gap-1 rounded-md border border-primary/25 bg-muted px-1.5 py-0.5 align-baseline text-xs text-muted-foreground hover:border-primary/50 hover:text-foreground";

export function SecretReferenceElement(props: PlateElementProps<TSecretReferenceElement>) {
    const [t] = useTranslation();
    const href = secretReferenceHistoryHref(props.element.uri);
    const safeLabel = sanitizeSecretLabel(props.element.label);
    const title = safeLabel ? `${safeLabel} — ${t("myAccount.secretHistory.title")}` : t("myAccount.secretHistory.title");
    return (
        <PlateElement {...props} as="span" className="inline-block" attributes={{ ...props.attributes, contentEditable: false }}>
            <a
                className={referenceClass}
                href={href}
                aria-label={title}
                title={title}
                onClick={href ? () => window.location.assign(href) : undefined}
            >
                <ReferenceLabel label={safeLabel} />
            </a>
            {props.children}
        </PlateElement>
    );
}

export function SecretReferenceElementStatic(props: SlateElementProps<TSecretReferenceElement>) {
    const [t] = useTranslation();
    const safeLabel = sanitizeSecretLabel(props.element.label);
    const title = safeLabel ? `${safeLabel} — ${t("myAccount.secretHistory.title")}` : t("myAccount.secretHistory.title");
    return (
        <SlateElement {...props} as="span" className="inline-block">
            <a
                className={referenceClass}
                href={secretReferenceHistoryHref(props.element.uri)}
                aria-label={title}
                title={title}
            >
                <ReferenceLabel label={safeLabel} />
            </a>
        </SlateElement>
    );
}
