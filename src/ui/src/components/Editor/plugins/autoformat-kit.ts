"use client";

import { AutoformatPlugin } from "@platejs/autoformat";

// Preserve the existing symbol substitutions using Plate's native input-rule runtime.
const patterns = [
    {
        match: String.fromCharCode(34),
        format: ["“", "”"],
    },
    {
        match: "'",
        format: ["‘", "’"],
    },
    {
        match: "--",
        format: "—",
    },
    {
        match: "...",
        format: "…",
    },
    {
        match: ">>",
        format: "»",
    },
    {
        match: "<<",
        format: "«",
    },
    {
        match: ["(tm)", "(TM)"],
        format: "™",
    },
    {
        match: ["(r)", "(R)"],
        format: "®",
    },
    {
        match: ["(c)", "(C)"],
        format: "©",
    },
    {
        match: "&trade;",
        format: "™",
    },
    {
        match: "&reg;",
        format: "®",
    },
    {
        match: "&copy;",
        format: "©",
    },
    {
        match: "&sect;",
        format: "§",
    },
    {
        match: "->",
        format: "→",
    },
    {
        match: "<-",
        format: "←",
    },
    {
        match: "=>",
        format: "⇒",
    },
    {
        match: ["<=", "≤="],
        format: "⇐",
    },
    {
        match: "!>",
        format: "≯",
    },
    {
        match: "!<",
        format: "≮",
    },
    {
        match: ">=",
        format: "≥",
    },
    {
        match: "<=",
        format: "≤",
    },
    {
        match: "!>=",
        format: "≱",
    },
    {
        match: "!<=",
        format: "≰",
    },
    {
        match: "!=",
        format: "≠",
    },
    {
        match: "==",
        format: "≡",
    },
    {
        match: ["!==", "≠="],
        format: "≢",
    },
    {
        match: "~=",
        format: "≈",
    },
    {
        match: "!~=",
        format: "≉",
    },
    {
        match: "+-",
        format: "±",
    },
    {
        match: "%%",
        format: "‰",
    },
    {
        match: ["%%%", "‰%"],
        format: "‱",
    },
    // Bare slashes belong to plain text, dates and paths. Use the equation editor for fractions.
    {
        match: "^o",
        format: "°",
    },
    {
        match: "^+",
        format: "⁺",
    },
    {
        match: "^-",
        format: "⁻",
    },
    {
        match: "~+",
        format: "₊",
    },
    {
        match: "~-",
        format: "₋",
    },
    {
        match: "^0",
        format: "⁰",
    },
    {
        match: "^1",
        format: "¹",
    },
    {
        match: "^2",
        format: "²",
    },
    {
        match: "^3",
        format: "³",
    },
    {
        match: "^4",
        format: "⁴",
    },
    {
        match: "^5",
        format: "⁵",
    },
    {
        match: "^6",
        format: "⁶",
    },
    {
        match: "^7",
        format: "⁷",
    },
    {
        match: "^8",
        format: "⁸",
    },
    {
        match: "^9",
        format: "⁹",
    },
    {
        match: "~0",
        format: "₀",
    },
    {
        match: "~1",
        format: "₁",
    },
    {
        match: "~2",
        format: "₂",
    },
    {
        match: "~3",
        format: "₃",
    },
    {
        match: "~4",
        format: "₄",
    },
    {
        match: "~5",
        format: "₅",
    },
    {
        match: "~6",
        format: "₆",
    },
    {
        match: "~7",
        format: "₇",
    },
    {
        match: "~8",
        format: "₈",
    },
    {
        match: "~9",
        format: "₉",
    },
];

export const AutoformatKit = [
    AutoformatPlugin.configure({
        options: {
            rules: [
                { mode: "block", type: "h1", match: "# " },
                { mode: "mark", type: "bold", match: "**" },
                ...patterns.map(({ match, format }) => ({ match, mode: "text" as const, format })),
            ],
        },
    }),
];
