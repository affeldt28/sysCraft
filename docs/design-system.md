# Console design

The console uses shadcn preset `b43eCCOdE`: Nova, neutral base, fuchsia theme,
pink charts, Inter, Lucide, default radius (0.625rem), default menu colors and
subtle menu accents. The light theme remains the default. SysCraft retains its
hosting navigation, grouped tools, live workflows and local SVG icon pipeline.

Surface and text tokens are softened from the preset: light mode uses pale gray
surfaces and charcoal text; dark mode uses layered blue-slate surfaces and soft
white text. The fuchsia actions and pink chart palette remain from the preset.

The official preset tokens are in `apps/console/src/styles/globals.css`; shared
components use the radius and color variables. Inter is served locally from
`apps/console/public/fonts`, with its license beside the font. Healthy and warning
statuses retain independent semantic colors rather than borrowing chart colors.

Layout uses 24px between page sections (20px on mobile), 20px between cards,
20px card body padding, and 32px page gutters (16px on mobile). The shared page
container owns section spacing so adjacent live panels cannot touch or accumulate
competing margins. Card headers have their own padding and border, with no negative
margins into the card body.

Preset source: https://ui.shadcn.com/init?base=radix&style=nova&baseColor=neutral&theme=fuchsia&chartColor=pink&iconLibrary=lucide&font=inter&radius=default&menuAccent=subtle&menuColor=default&preset=b43eCCOdE

The preset was integrated from the official registry without running the CLI on
the host. Run checks inside a container with `sh syscraft check-types` and
`sh syscraft build`.
