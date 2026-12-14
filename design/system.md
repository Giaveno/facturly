# Facturly — captured design system

Source-derived reference, not a proposed starter. Captured for the invoice import and invoice action design study. This is a deliberately bounded inventory, not every literal in the application stylesheet.

## Sources

- `src/app/globals.css`: root palette, body typography, application shell, forms, surfaces and buttons.
- `src/app/(app)/invoices/invoices.module.css`: invoice sizing, primary action, solid focus outline and responsive controls.
- `src/components/ui/select.css`: Select typography, dimensions, radius and overlay shadow.
- `src/components/ui/select.tsx`: Select component structure; no additional visual tokens.

## Colors — 14

| Token | Value | Usage | Source |
| --- | --- | --- | --- |
| background | #f5f4ef | Page background | `src/app/globals.css` :root |
| foreground | #1b212b | Main text, strong hover | `src/app/globals.css` :root |
| border | #d4d7dc | Dividers and control outlines | `src/app/globals.css` :root |
| muted | #56616f | Secondary text | `src/app/globals.css` :root |
| blue | #174cdb | Primary action, selected state, focus | `src/app/globals.css` :root |
| surface | #fcfcf9 | Forms and panels | `src/app/globals.css` :root |
| success | #2d7654 | Positive status text | `src/app/globals.css` :root |
| warning | #986b16 | Warning accents, not small text on cream | `src/app/globals.css` :root |
| danger | #b24b43 | Destructive action text | `src/app/globals.css` :root |
| blue-soft | #e9edf8 | Selected navigation, hover surface | `src/app/globals.css` :root |
| white | white | Primary label, input surface | `src/app/globals.css` .button |
| blue-hover | #0e3bb9 | Primary hover | `src/app/globals.css` .button:hover |
| sidebar | #f8f7f2 | Navigation surface | `src/app/globals.css` .sidebar |
| shadow-ink | #1b212b1a | Select overlay shadow | `src/components/ui/select.css` .app-select-content |

## Typography — 1 family, 6 sizes, 3 weights

Family: `Arial, Helvetica, sans-serif` from `src/app/globals.css` body and `src/components/ui/select.css` .app-select-content. System fonts only.

Sizes: 12px (button), 13px (invoice body), 14px (body), 16px (empty-state heading/mobile Select), 18px (invoice section heading), 30px (page heading). Sources: `src/app/globals.css` body/.button/.page-heading; `src/app/(app)/invoices/invoices.module.css` .list/.empty-state/mobile rules.

Weights: 400 (Select), 600 (buttons), 700 (brand), from `src/components/ui/select.css` .app-select-trigger and `src/app/globals.css` .button/.brand.

Body line-height 1.5; heading line-height 1.15. Source: `src/app/globals.css` body/.page-heading.

## Spacing — 8

4, 8, 12, 16, 20, 24, 28, 44px. Sources: `src/app/globals.css` .nav-group/.button/.review-query-controls/.form-grid/.upload-layout/.surface/.page-heading/.page-content.

## Radius — 3

4px (Select item), 6px (button/Select trigger), 10px (surface). Sources: `src/components/ui/select.css` .app-select-item/.app-select-trigger; `src/app/globals.css` .surface.

## Shadow — 1

`0 8px 28px #1b212b1a` is the first existing Select overlay shadow layer (`src/components/ui/select.css`). Reference only; the study keeps main panels flat.

## Component rules and design-only adaptations

- Existing source buttons: `.button` and submit controls use blue fill, white label, 6px radius, 600 weight. Secondary uses surface and border. Import currently references `.btn`, which is not this global button contract; implementation must reconcile that rather than add another disconnected button family.
- Invoice controls already use minimum 44px height and 10px 12px padding (`invoices.module.css`). All study buttons and interactive controls adopt at least 44px height and width; this is a proposed consistency rule, not a claim all existing controls already comply.
- Primary: blue/white; hover blue-hover. Secondary: surface/foreground with border; hover blue-soft/blue border. Quiet: transparent/blue; hover blue-soft. Danger: surface/danger with danger border; hover danger/white. Quiet and danger variants are design proposals composed only of captured tokens.
- Focus: 3px solid blue, 3px offset (`invoices.module.css`). Disabled: native disabled and opacity .55 (`invoices.module.css`). Loading: static visible text with aria-busy; no motion required.
- Native Select in mockups stands in for the application's shared Select; production should retain that shared component.
- At 720px, stack form columns and allow actions to wrap (`globals.css`, `invoices.module.css`). Decorative prototypes must never invoke live fiscal actions.
- Import boundary: preview first, confirmation saves pending review only; neither action approves nor emits. Conflict/error blocks confirmation. Facturas fiscal actions retain their existing eligibility rules.

## Study self-check

Each artboard must use only the 14 colors and single font stack above. New layout proportions are design decisions, not newly claimed application tokens. Inline CSS/JS only; no external requests, fonts, assets or app routes. Reduced motion override required. Simulated fiscal actions must say they are simulated. No invented counts should be presented as live application data.
