# SysCraft rendered review

Screenshots show the existing application in **live mode**, using a real Rust
agent, fresh isolated PGlite state and a disposable Docker engine. They contain
only review accounts and actual fixture runtime state. Production data, secrets,
credentials and browser storage are not included. Empty/error states are genuine
application responses, not substituted mock records.

`audit.json` records viewport, theme, loaded fonts, horizontal overflow and axe
WCAG A/AA findings for each screenshot. The implementation report records human
visual inspection and the limits of automated checks. Passing axe is not a full
WCAG conformance certification.

## Reproduce inside containers

1. Build the existing development image with `docker compose build development`.
2. Start a fresh `docker:29-dind` fixture with the daemon label
   `io.syscraft.integration=true`, a Unix socket, and temporary Docker volumes at
   `/var/run`, `/var/lib/syscraft` and `/tmp`. Publish no host ports. Never mount the
   host Docker socket or production service data.
3. Start a development-image worker using `--network container:<fixture>` and
   `--volumes-from <fixture>`. Run all remaining commands **inside that worker**.
4. Run `cargo build --locked -p syscraft-agent` and
   `bun x playwright install --with-deps chromium`.
5. Install axe in a temporary tooling directory, separate from project dependencies:
   `mkdir -p /tmp/syscraft-axe && cd /tmp/syscraft-axe && bun add --ignore-scripts @axe-core/playwright`.
6. From `/workspace`, start the real review environment with
   `SYSCRAFT_BRAND_REVIEW=isolated bun ops/brand/start-review.ts`.
7. In another worker shell, run:

```sh
SYSCRAFT_BRAND_REVIEW=isolated \
SYSCRAFT_REVIEW_URL=http://127.0.0.1:3019 \
SYSCRAFT_REVIEW_AXE_MODULE=/tmp/syscraft-axe/node_modules/@axe-core/playwright \
node docs/brand/review/capture.mjs
```

The capture script creates only a temporary review administrator in that isolated
environment. It keeps the session in memory. Review the generated screenshots
and JSON, then copy only those sanitized artifacts out of the worker. Delete the
worker/fixture and their temporary volumes after the audit. The committed fonts
require no network access at runtime.

Existing `apps/console/e2e/brand.spec.ts` regression cases also run through the
project's Playwright fixture, covering all five widths and both themes, local
fonts, full/collapsed logos, system preference changes and persisted choices.

## Recorded outcome

The final capture contains **136 states**, with zero detected horizontal overflow
and zero axe violations. See [screenshots](INDEX.md),
[initial findings](initial-findings.json) and the
[implementation report](../IMPLEMENTATION_REPORT.md) for fixes and limitations.
Automated checks do not establish complete WCAG conformance.
