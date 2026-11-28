# AlphaPips — Design System & Visual Identity Reference

**Core Files:** `src/app/globals.css` · `src/app/layout.tsx` · `src/components/theme-provider.tsx` · `src/components/settings/preferences-center-tab.tsx`

---

## 1. Approved Themes (Exactly 3 Canonical Themes)

Theme selection is managed by `normalizeTheme(value)` in `src/components/theme-provider.tsx` and persisted via `UserSettings.theme` + `localStorage` + pre-hydration inline script in `src/app/layout.tsx`:
- `"nordic"` → **Nordic** (Light)
- `"terminal"` (alias `"sleek-terminal"`) → **Sleek Terminal** (Hybrid Light/Dark)
- `"institutional"` (aliases `"slate"`, `"slate-contrast"`) → **Slate Contrast** (Dark)

> **Important DOM Rule**: Tailwind's `.dark` class and `colorScheme: "dark"` are applied **only** when `theme === "institutional"`. Both `nordic` and `terminal` run with `colorScheme: "light"` and no `.dark` root class.

---

## 2. Sleek Terminal Hybrid Palette (`#BBE6E4`, `#FFFFFF`, `#3C6E71`)

Sleek Terminal intentionally pairs **deep teal structural chrome** with **bright white and aqua content areas** rather than a monochrome dark UI:

| Token / Surface | Exact Color | Usage |
|---|---|---|
| `--terminal-canvas` / `--background` | `#F3FAFA` | Main application workspace canvas |
| `--terminal-surface` / `--card` / `--popover` | `#FFFFFF` | Cards, dialogs, inputs, table rows, chart panels |
| `--terminal-surface-subtle` / `--secondary` / `--muted` | `#E9F6F5` | Table headers, secondary panels, subtle wells |
| `--terminal-border` / `--border` | `#CEE4E3` | Card borders, dividers, input borders |
| `--terminal-sidebar` / `--sidebar` | `#3C6E71` | Desktop & mobile sidebar navigation background |
| `--terminal-sidebar-foreground` | `#FFFFFF` | Sidebar text and icons |
| `--terminal-sidebar-active` | `#BBE6E4` | Active sidebar navigation pill |
| `--terminal-sidebar-active-foreground` | `#1F4447` | Text/icon color inside active `#BBE6E4` nav pill |
| Sidebar hover | `rgba(187, 230, 228, 0.2)` | Soft translucent aqua hover state |
| `--terminal-primary-action` / `--primary` | `#3C6E71` | Primary CTA buttons with `#FFFFFF` text |
| `--terminal-chart-primary` / `--chart-1` | `#3C6E71` | Primary chart series |
| `--terminal-chart-secondary` / `--chart-2` | `#BBE6E4` | Secondary chart series & progress track (`[data-slot="progress"]`) |
| Primary / Muted Ink on White | `#1F3F42` / `#52797C` | High-contrast WCAG AA+ text (`>= 10:1` primary, `>= 4.5:1` muted) |

---

## 3. Typography & Display Density

Managed in `src/components/theme-provider.tsx` (`DndInterfaceFont`, `DndDisplayFont`, `DndFinancialFont`, `DndFontSize`, `DndDensity`):
- **Interface Font**: `default` (system/Inter), `inter`, `jakarta` (Plus Jakarta Sans)
- **Display / Heading Font**: `default`, `jakarta`, `inter`, `playfair` (Playfair Display), `cinzel`, `system`
- **Financial / Technical Font**: `jetbrains` (JetBrains Mono — tabular numbers for prices, R-multiples, P&L) or `system`
- **Font Size & Density**: `small` / `medium` / `large` / `xlarge`, and `compact` / `comfortable` / `spacious`

---

## 4. Shared UI Components & Navigation

- **Primitives**: Shadcn/Radix UI primitives in `src/components/ui/*` (`Button`, `Card`, `Badge`, `Input`, `Textarea`, `Select`, `Switch`, `Tabs`, `Dialog`, `DropdownMenu`, `Progress`, `sonner` toasts).
- **Financial Formatting**: Always use `formatCents` / `formatSignedCents` (`src/lib/money.ts`) so sign (`+` / `-`) accompanies color (`text-profit` / `text-loss`). Respect global privacy masking (`usePrivacyStore`).
- **Charts**: Recharts components (`src/components/charts/equity-curve-chart.tsx`, `chart-theme.ts`) read CSS custom properties (`--chart-1`, `--chart-2`, `--card`, `--border`) so all three themes adapt automatically.
- **Navigation**: `Sidebar` (desktop, collapsible), `TopBar` (global controls, workspace/widget toggles, profile menu), `MobileNav` (bottom nav + sheet drawer for `< 768px`).
