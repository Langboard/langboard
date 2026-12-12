import { cn } from "@/core/utils/ComponentUtils";

export type TAgentSlotGlyphId =
    | "orbit"
    | "prism"
    | "hex"
    | "diamond"
    | "spark"
    | "ring"
    | "cross"
    | "clover"
    | "arc"
    | "grid"
    | "kite"
    | "wave"
    | "delta"
    | "lens"
    | "node"
    | "crest";

export const AGENT_SLOT_GLYPH_IDS: readonly TAgentSlotGlyphId[] = [
    "orbit",
    "prism",
    "hex",
    "diamond",
    "spark",
    "ring",
    "cross",
    "clover",
    "arc",
    "grid",
    "kite",
    "wave",
    "delta",
    "lens",
    "node",
    "crest",
] as const;

// Subtle, understated tints so each concurrent subagent is distinguishable without visual noise.
const GLYPH_TONE: Record<TAgentSlotGlyphId, string> = {
    orbit: "text-sky-600/80 dark:text-sky-400/80",
    prism: "text-violet-600/80 dark:text-violet-400/80",
    hex: "text-emerald-600/80 dark:text-emerald-400/80",
    diamond: "text-amber-600/80 dark:text-amber-400/80",
    spark: "text-rose-600/80 dark:text-rose-400/80",
    ring: "text-teal-600/80 dark:text-teal-400/80",
    cross: "text-indigo-600/80 dark:text-indigo-400/80",
    clover: "text-lime-600/80 dark:text-lime-400/80",
    arc: "text-cyan-600/80 dark:text-cyan-400/80",
    grid: "text-fuchsia-600/80 dark:text-fuchsia-400/80",
    kite: "text-orange-600/80 dark:text-orange-400/80",
    wave: "text-blue-600/80 dark:text-blue-400/80",
    delta: "text-pink-600/80 dark:text-pink-400/80",
    lens: "text-slate-600/80 dark:text-slate-300/80",
    node: "text-purple-600/80 dark:text-purple-400/80",
    crest: "text-stone-600/80 dark:text-stone-300/80",
};

function resolveGlyphId(glyphId?: string): TAgentSlotGlyphId {
    if (glyphId && (AGENT_SLOT_GLYPH_IDS as readonly string[]).includes(glyphId)) {
        return glyphId as TAgentSlotGlyphId;
    }
    return "orbit";
}

function GlyphShape({ id }: { id: TAgentSlotGlyphId }) {
    switch (id) {
        case "orbit":
            return (
                <>
                    <circle cx="8" cy="8" r="2.2" />
                    <ellipse cx="8" cy="8" rx="6" ry="2.8" transform="rotate(-28 8 8)" />
                </>
            );
        case "prism":
            return (
                <>
                    <polygon points="8,2.2 13.5,12.5 2.5,12.5" />
                    <line x1="8" y1="2.2" x2="8" y2="12.5" />
                </>
            );
        case "hex":
            return <polygon points="8,2 13,5 13,11 8,14 3,11 3,5" />;
        case "diamond":
            return (
                <>
                    <polygon points="8,2 14,8 8,14 2,8" />
                    <circle cx="8" cy="8" r="1.4" />
                </>
            );
        case "spark":
            return <path d="M8 2 L9.5 6.5 L14 8 L9.5 9.5 L8 14 L6.5 9.5 L2 8 L6.5 6.5 Z" />;
        case "ring":
            return (
                <>
                    <circle cx="8" cy="8" r="5.5" />
                    <circle cx="8" cy="8" r="2" />
                </>
            );
        case "cross":
            return (
                <>
                    <line x1="8" y1="2.5" x2="8" y2="13.5" />
                    <line x1="2.5" y1="8" x2="13.5" y2="8" />
                    <circle cx="8" cy="8" r="2.2" />
                </>
            );
        case "clover":
            return (
                <>
                    <circle cx="8" cy="5" r="2.2" />
                    <circle cx="8" cy="11" r="2.2" />
                    <circle cx="5" cy="8" r="2.2" />
                    <circle cx="11" cy="8" r="2.2" />
                </>
            );
        case "arc":
            return (
                <>
                    <path d="M3 11 A5 5 0 0 1 13 11" />
                    <path d="M5.5 11 A2.5 2.5 0 0 1 10.5 11" />
                </>
            );
        case "grid":
            return (
                <>
                    <rect x="3" y="3" width="4" height="4" rx="0.8" />
                    <rect x="9" y="3" width="4" height="4" rx="0.8" />
                    <rect x="3" y="9" width="4" height="4" rx="0.8" />
                    <rect x="9" y="9" width="4" height="4" rx="0.8" />
                </>
            );
        case "kite":
            return <polygon points="8,2 13,6.5 8,14 3,6.5" />;
        case "wave":
            return (
                <>
                    <path d="M2.5 6.5 Q5.25 3.5 8 6.5 T13.5 6.5" />
                    <path d="M2.5 10.5 Q5.25 7.5 8 10.5 T13.5 10.5" />
                </>
            );
        case "delta":
            return (
                <>
                    <polygon points="8,2.5 13.5,12.5 2.5,12.5" />
                    <circle cx="8" cy="9.5" r="1.2" />
                </>
            );
        case "lens":
            return (
                <>
                    <path d="M2.5 8 Q8 3 13.5 8 Q8 13 2.5 8 Z" />
                    <circle cx="8" cy="8" r="1.6" />
                </>
            );
        case "node":
            return (
                <>
                    <circle cx="4.5" cy="4.5" r="1.7" />
                    <circle cx="11.5" cy="4.5" r="1.7" />
                    <circle cx="8" cy="11.5" r="1.7" />
                    <line x1="6" y1="5.2" x2="10" y2="5.2" />
                    <line x1="5.2" y1="6" x2="7.2" y2="10" />
                    <line x1="10.8" y1="6" x2="8.8" y2="10" />
                </>
            );
        case "crest":
            return (
                <>
                    <path d="M3 11.5 L5.5 5.5 L8 8.5 L10.5 5.5 L13 11.5 Z" />
                </>
            );
    }
}

/** Tiny understated geometric micro-glyph identifying one active AI subagent slot. */
export default function AgentSlotGlyph({
    glyphId,
    title,
    className,
}: {
    glyphId?: string;
    title?: string;
    className?: string;
}) {
    const id = resolveGlyphId(glyphId);
    return (
        <svg
            viewBox="0 0 16 16"
            width="14"
            height="14"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.4"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden={title ? undefined : true}
            role={title ? "img" : undefined}
            aria-label={title}
            data-agent-slot-glyph={id}
            className={cn("inline-block size-3.5 shrink-0", GLYPH_TONE[id], className)}
        >
            <GlyphShape id={id} />
        </svg>
    );
}
