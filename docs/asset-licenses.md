# Asset licences

Third-party and original visual assets in Fitness AI, and where they come from.

## Muscle diagrams (FIT-32)

| Asset | Source | Licence |
|---|---|---|
| Front and back anatomy, 23 muscle regions (`src/components/muscle-map/anatomy.ts`) | Original artwork drawn for Fitness AI (control points and limb segments, rendered as inline SVG at run time) | Fitness AI project, no third-party rights |

- No third-party images, illustrations, icon sets or anatomy references were copied or traced.
- No external image URLs: the diagrams are inline SVG generated from `anatomy.ts`, with no
  `<image>`, `<use>` or network request (covered by unit and Playwright tests).
- Colours come from the app's theme tokens (`--fa-muscle-*` in `src/styles/tokens.css`).
- Exercise movement illustrations are not part of this release: the catalog's `illustration` field
  is `null` for every exercise. Any future illustration must record its source, licence and author
  in that field and in this file.

## Other assets

- Icons: [Lucide](https://lucide.dev) (`lucide-react`), ISC licence.
- Font: Inter (`@fontsource-variable/inter`), SIL Open Font License 1.1.

## Development-only tools

- `@axe-core/playwright` and `axe-core` (accessibility tests, FIT-32): Mozilla Public License 2.0,
  development dependencies only, never shipped to the browser.
