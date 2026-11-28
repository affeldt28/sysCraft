# SysCraft — Brand guidelines

Version 1.0 · Proposed identity

![SysCraft brand banner](brand-banner.svg)

## 1. Identity and positioning

- **Name:** SysCraft in prose; **sysCraft** in the wordmark. Pronounced “sis-craft”.
- **Category:** Open-source hosting and server management platform; an alternative to Plesk and cPanel.
- **Primary tagline:** Your systems. Your freedom.
- **Secondary tagline:** Infrastructure, crafted differently.
- **Community message:** Built openly. Owned by you.
- **Mission:** Make professional hosting management accessible without unnecessary complexity or proprietary restrictions.
- **Personality:** Independent, precise, capable, approachable, transparent.
- **Audience:** System administrators, developers, self-hosters and hosting providers.

These are positioning goals, not claims about features or licensing that have not yet been implemented or verified.

## 2. Logo system

| Dark background | Light background |
| --- | --- |
| ![Dark logo](logo-dark.svg) | ![Light logo](logo-light.svg) |

Use the dark-background logo on Carbon or Graphite and the light-background logo on white or Porcelain. The interlocking geometric mark represents interconnected systems and craftsmanship.

In full-color wordmarks, **Craft is always Craft Magenta (`#D91A8C`)**; **sys** uses
the theme foreground. Monochrome variants use one foreground color throughout.

| Application icon | Monochrome on light |
| --- | --- |
| ![Icon](icon.svg) | ![Monochrome logo](logo-mono-light.svg) |

A [white monochrome logo](logo-mono-dark.svg) and [favicon](favicon.svg) are also supplied. Use monochrome variants on busy backgrounds or where color reproduction is limited. Keep clear space of at least one quarter of the mark height on all sides; minimum suggested mark size 24 CSS px, full lockup 140 CSS px. Do not stretch, rotate, recolor arbitrarily, add shadows or apply gradients. Test small-size readability.

Logo wordmarks and the banner use outlined Space Grotesk paths for consistent
rendering without font fallbacks. Illustrative layouts reuse the same wordmark paths.

## 3. Color system

![Primary palette](palette.svg)

| Token | Hex | Role |
| --- | --- | --- |
| Craft Magenta | `#D91A8C` | Fixed primary brand color |
| Carbon | `#111116` | Dark background |
| Graphite | `#1C1C24` | Dark surface |
| Porcelain | `#F7F7FA` | Light background |
| Pure White | `#FFFFFF` | Light surface / on-primary text |

### Extended brand scale

| Shade | Hex |
| --- | --- |
| 50 | `#FDF2F8` |
| 100 | `#FCE7F3` |
| 200 | `#FBCFE8` |
| 300 | `#F9A8D4` |
| 400 | `#F472B6` |
| 500 | `#EC4899` |
| 600 | `#D91A8C` |
| 700 | `#B81575` |
| 800 | `#92105D` |
| 900 | `#700D48` |
| 950 | `#420526` |

Use roughly 60% foundation, 30% neutral surfaces and 10% accent as a visual heuristic, not a strict quota. Reserve magenta for primary actions, selected controls, focus and brand emphasis. Avoid large saturated dashboard surfaces and gradients. Use Craft 700 for light-theme accent text and Craft 400 for dark-theme accent text.

### Semantic states

| State | Base | Light text | Dark text |
| --- | --- | --- | --- |
| Success | `#22C55E` | `#15803D` | `#4ADE80` |
| Warning | `#F59E0B` | `#92400E` | `#FBBF24` |
| Error | `#EF4444` | `#B91C1C` | `#F87171` |
| Information | `#3B82F6` | `#1D4ED8` | `#93C5FD` |

Pair semantic colors with labels or icons; never rely on color alone. Verify contrast on actual rendered surfaces. WCAG 2.2 AA target: 4.5:1 for normal text, 3:1 for large text and relevant non-text controls. Use the darker hover shade where necessary, and maintain visible keyboard focus.

## 4. Typography

- [Space Grotesk](https://fonts.google.com/specimen/Space+Grotesk): headings and marketing.
- [Inter](https://fonts.google.com/specimen/Inter): UI and body text.
- [JetBrains Mono](https://fonts.google.com/specimen/JetBrains+Mono): code, logs, terminals and configuration.

| Role | Size | Weight |
| --- | --- | --- |
| Hero | 48–64px | 700 |
| Page heading | 32px | 700 |
| Section heading | 24px | 600 |
| Card heading | 18px | 600 |
| Body | 14–16px | 400 |
| Interface label | 13–14px | 500 |
| Caption | 12px | 400 |
| Code | 13px | 400 |

Use responsive sizing and comfortable line heights (1.4–1.6 for prose). Prefer locally hosted fonts where practical; retain license notices. Font files are not included.

## 5. Product design

![Dark dashboard concept](dashboard-dark.svg)

![Light dashboard concept](dashboard-light.svg)

Mockups illustrate styling and example data, not a required feature list. Build on a 4px spacing grid; use 6px button, 8px card and 12px dialog radii. Prefer subtle 1px borders over heavy shadows. Use Lucide-style outline icons, consistent sizes and strokes. Motion should be restrained (150–250ms) and respect reduced-motion settings. Support dark, light and system preferences.

- Primary buttons: magenta background, white label; secondary buttons: neutral outline; tertiary actions: accessible accent text.
- Navigation: tinted selected background, contrasting accent text, clear active indicator.
- Forms: persistent labels, explicit errors, visible focus, disabled states and keyboard support.
- Tables: readable alignment, tabular numbers, sensible density, responsive overflow and empty/loading/error states.
- Status: semantic text with icon or indicator; confirmation for destructive actions.
- Charts: magenta for primary series, distinguish additional series with labels and patterns; do not encode status with magenta alone.

Use [tokens.css](tokens.css) as the canonical palette and adapt it to the project's existing theme architecture.

## 6. Voice and messaging

Write like a capable fellow system administrator. Be clear, factual and direct. Avoid hype, artificial friendliness and unexplained jargon. Explain errors and provide actionable next steps.

| Avoid | Prefer |
| --- | --- |
| Revolutionary hosting experience | Hosting, simplified. |
| Unlock unlimited potential | Take control of your servers. |
| Leverage our powerful ecosystem | Extend SysCraft with integrations. |
| Oops! Something went wrong! | The service could not be restarted. |

## 7. Website direction

![Website hero concept](website-concept.svg)

Dark technical foundation, selective magenta emphasis, concise hero message, documentation and source links. Suggested headline: “Your infrastructure. Without limits.” Describe open-source, self-hosting and independence only insofar as the actual product supports those claims. Prefer product screenshots to decorative stock imagery.

## 8. Product architecture

Use the master brand with descriptive suffixes rather than independent identities: SysCraft Core, Agent, CLI, Hub, API, SDK, Docs and potentially Cloud. These are naming conventions for future components, not requirements to build them.

## 9. Implementation and governance

See [LLM instructions](LLM_INSTRUCTIONS.md) for repository application workflow. Centralize tokens, reuse shared components, and update this document alongside approved design changes. The fixed requirement is the primary magenta; other choices are proposed defaults. The logo is conceptual, mockups are illustrative, and formal accessibility and trademark clearance are still needed. Existing third-party SysCraft names were identified in earlier preliminary screening; verify naming rights before public launch.
