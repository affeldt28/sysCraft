# Local application fonts

- Inter Variable: existing local interface/body font; `Inter-LICENSE.txt` retained.
- Space Grotesk variable, weight 300–700: branding and major headings.
- JetBrains Mono variable, weight 100–800: code, configuration and logs.

Space Grotesk and JetBrains Mono are converted from pinned upstream Google Fonts
TTF sources to WOFF2 without subsetting. The original OFL notices are included.
`SOURCES.json` records immutable source URLs, original file hashes and delivered
WOFF2 hashes. No runtime request to a font CDN is required. Browser/platform fonts
are fallback only while a local font loads or if a font cannot be decoded.

The full `sysCraft` SVG wordmark is outlined from Space Grotesk at weight 700.
Its symbol retains the supplied path geometry. Color assets use the theme's
foreground for `sys` and exact `#D91A8C` for `Craft`; monochrome assets retain one ink.
