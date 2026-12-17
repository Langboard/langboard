# Langboard App Icon Specification & Style Guide

Every Langboard App **MUST** provide a distinct, recognizable icon. Generic placeholder icons (such as a puzzle piece) are **not** permitted for published or pinned apps.

## 1. Manifest Contract

Apps declare their icons in the package manifest (`langboard-app.json` / `store` metadata):

```json
{
  "store": {
    "icon": "panel/assets/icon.svg",
    "icon_dark": "panel/assets/icon-dark.svg",
    "rail_icon": "panel/assets/rail-icon.svg"
  }
}
```

| Field | Required | Format | Surface |
| --- | --- | --- | --- |
| `store.icon` | **Required** | SVG (preferred) or PNG (`>= 128×128`) | App Store cards, Settings, and the Activity Rail in the light theme when the package has no `rail_icon` |
| `store.icon_dark` | Recommended | SVG or PNG | Dark theme App Store cards and Settings, and the Activity Rail in the dark theme when the package has no `rail_icon` (falls back to `store.icon`) |
| `store.rail_icon` | Recommended | Monochrome SVG (`24×24`) | Activity Rail in both themes (`20×20` optical frame) |

- Asset paths must stay under `panel/` with no `..` traversal segments and are served via `/apps/packages/<appKey>/<sha256>/<asset>`.
- SVG assets must be static (no `<script>`, no external `<image href="http...">`, no inline event handlers).
- `store.rail_icon` is one glyph and takes no dark twin. The rail uses it as a mask and fills the shape with its own text color, so the colors painted in the file are ignored and only its opaque strokes and fills show. A host from before `store.rail_icon` refuses the whole package, so publish such a package only for hosts that carry it.
- `panel.icon` belongs to the declaration and is at most 32 characters long. The rail only tries it as an image address, so it cannot name a package asset; it is not the way to give an app a rail icon.

## 2. Visual Style Guide (Matching Langboard's Activity Rail)

Langboard's Activity Rail uses **Lucide** outline icons at `20×20px` (`size-5`) inside a `40×40px` (`size-10`) hit target. App icons should harmonize with these exact optical proportions:

- **ViewBox**: `0 0 24 24`
- **Safe Area**: Keep primary geometry within `2px` inset (`20×20` live area, coordinates `2..22`).
- **Stroke Weight**: `1.75` (`stroke-width="1.75"`), `stroke-linecap="round"`, `stroke-linejoin="round"`.
- **Color (Rail Icon)**:
  - Draw `store.rail_icon` with `stroke="currentColor"` / `fill="none"`, or with any opaque paint. The rail fills the glyph with its own text color, so it inherits `text-muted-foreground`, `hover:text-foreground`, and active `text-primary` automatically in both Light and Dark themes.
  - Without a `rail_icon` the rail shows `store.icon` / `store.icon_dark` as pictures in the same `20×20` frame. A mark that keeps its own color then needs both: `store.icon` (high contrast on `#ffffff` / `#f8fafc`) and `store.icon_dark` (high contrast on `#0b0d12` / `#18181b`, minimum WCAG AA `4.5:1`).
- **Optical Simplicity**: At `20×20px`, avoid fine hairlines (`< 1.25px`), tiny text, or more than 4–5 geometric primitives.
- **No Built-in Background Box**: The host rail and App Store card provide the container frame (`rounded-md` on rail, `rounded-2xl` in Store). Icons should be transparent-background glyphs.

## 3. Fallback Behavior

If an installed or manually registered app has not yet supplied `store.icon`:

1. Langboard never renders a generic puzzle icon.
2. The host renders a monochrome `20×20` rounded-square monogram glyph (`border-current/45`, 1–2 uppercase initials derived from the app name/key) matching the optical weight of Lucide rail icons until the app package supplies its own SVG asset.
