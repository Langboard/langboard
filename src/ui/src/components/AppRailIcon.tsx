import { useState } from "react";
import { packageAsset, type PackageInstallation } from "@/components/AppPackageIcon";
import { cn } from "@/core/utils/ComponentUtils";

interface IAppRailIconProps {
    appKey: string;
    name: string;
    installation?: PackageInstallation | null;
    fallbackUrl?: string;
    fallbackDarkUrl?: string;
    className?: string;
}

function deriveMonogram(name: string, appKey: string): string {
    const cleaned = (name || appKey).trim();
    const parts = cleaned.split(/[\s._-]+/).filter(Boolean);
    if (parts.length >= 2) {
        return `${parts[0][0] ?? ""}${parts[1][0] ?? ""}`.toUpperCase();
    }
    return cleaned.slice(0, 2).toUpperCase() || "AP";
}

function BuiltinEcosystemGlyph({ appKey, className }: { appKey: string; className?: string }) {
    const key = appKey.toLowerCase();
    const common = {
        viewBox: "0 0 24 24",
        fill: "none",
        stroke: "currentColor",
        strokeWidth: 1.75,
        strokeLinecap: "round" as const,
        strokeLinejoin: "round" as const,
        className: cn("size-5 shrink-0", className),
        "aria-hidden": true as const,
    };

    if (key.includes("dokploy")) {
        return (
            <svg {...common}>
                <path d="M12 3 4.5 7.25v9.5L12 21l7.5-4.25v-9.5L12 3Z" />
                <path d="M12 12 4.5 7.25" />
                <path d="M12 12l7.5-4.75" />
                <path d="M12 12v9" />
                <circle cx="12" cy="7.5" r="1.25" fill="currentColor" stroke="none" />
            </svg>
        );
    }

    if (key.includes("erp")) {
        return (
            <svg {...common}>
                <rect x="3.5" y="4" width="7" height="7" rx="1.5" />
                <rect x="13.5" y="4" width="7" height="7" rx="1.5" />
                <rect x="3.5" y="13.5" width="7" height="6.5" rx="1.5" />
                <path d="M13.5 16.75h7" />
                <path d="M17 13.5v6.5" />
            </svg>
        );
    }

    if (key.includes("github")) {
        return (
            <svg {...common}>
                <circle cx="6" cy="6" r="2.5" />
                <circle cx="18" cy="6" r="2.5" />
                <circle cx="12" cy="18" r="2.5" />
                <path d="M6 8.5v2a3 3 0 0 0 3 3h6a3 3 0 0 0 3-3v-2" />
                <path d="M12 13.5v2" />
            </svg>
        );
    }

    if (key.includes("glitchtip") || key.includes("sentry")) {
        return (
            <svg {...common}>
                <circle cx="12" cy="12" r="8.5" />
                <path d="M12 7.5v5" />
                <circle cx="12" cy="16" r="0.85" fill="currentColor" stroke="none" />
            </svg>
        );
    }

    if (key.includes("twiz") || key.includes("twee")) {
        return (
            <svg {...common}>
                <path d="m4.5 4.5 6.8 15.2 2.4-5.7 5.8-2.4L4.5 4.5Z" />
                <circle cx="17.5" cy="17.5" r="2.25" />
            </svg>
        );
    }

    return null;
}

export default function AppRailIcon({
    appKey,
    name,
    installation,
    fallbackUrl,
    fallbackDarkUrl,
    className,
}: IAppRailIconProps) {
    const [failed, setFailed] = useState<Set<string>>(() => new Set());
    const source = packageAsset(appKey, installation, installation?.store?.icon) ?? fallbackUrl;
    const darkSource = packageAsset(appKey, installation, installation?.store?.icon_dark) ?? fallbackDarkUrl;

    const hasLight = !!source && !failed.has(source);
    const hasDark = !!darkSource && !failed.has(darkSource);

    if (hasLight || hasDark) {
        return (
            <span className={cn("inline-flex size-5 shrink-0 items-center justify-center overflow-hidden rounded-[4px]", className)}>
                {hasLight && (
                    <img
                        src={source}
                        alt=""
                        loading="lazy"
                        decoding="async"
                        className={cn("size-full object-contain", hasDark && "dark:hidden")}
                        onError={() => setFailed((prev) => new Set([...prev, source!]))}
                    />
                )}
                {hasDark && (
                    <img
                        src={darkSource}
                        alt=""
                        loading="lazy"
                        decoding="async"
                        className={cn("size-full object-contain", hasLight ? "hidden dark:block" : "")}
                        onError={() => setFailed((prev) => new Set([...prev, darkSource!]))}
                    />
                )}
            </span>
        );
    }

    const builtin = BuiltinEcosystemGlyph({ appKey, className });
    if (builtin) return builtin;

    return (
        <span
            aria-hidden="true"
            className={cn(
                "inline-flex size-5 shrink-0 items-center justify-center rounded-[5px] border border-current/45 text-[9.5px] font-semibold leading-none tracking-tight",
                className
            )}
        >
            {deriveMonogram(name, appKey)}
        </span>
    );
}
