# SysCraft brand kit

Copy this directory into your repository (for example `docs/brand/`). Keep the Markdown and SVGs together so relative image links work.

- [Brand guidelines](BRAND_GUIDELINES.md)
- [Coding LLM instructions](LLM_INSTRUCTIONS.md)
- [CSS design tokens](tokens.css)
- SVG files in this directory: logos, favicon, palette and static dashboard/website concepts.

Prompt your coding agent: “Read docs/brand/LLM_INSTRUCTIONS.md and apply the SysCraft brand to the existing project.” Adjust the path if you install elsewhere.

Illustrative layouts retain their content and reuse the approved outlined
wordmark. Application logo variants derive from the supplied symbol and use
Space Grotesk outlines: theme foreground for `sys`, `#D91A8C` for `Craft`, and one
ink for monochrome variants. Locally hosted fonts and license notices live in
`apps/console/public/fonts`. See the [implementation report](IMPLEMENTATION_REPORT.md)
and [rendered review](review/README.md) for the current implementation and evidence.
