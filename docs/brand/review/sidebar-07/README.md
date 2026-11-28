# Sidebar layout review

The screenshots show the signed-in Appearance page against a fresh PostgreSQL
test database, using the existing Chromium brand regression fixture. The account
visible in some frames is the fixture's `e2e@example.test` administrator.

| State | Light | Dark |
| --- | --- | --- |
| 1440 px expanded | [Screenshot](light-1440.png) | [Screenshot](dark-1440.png) |
| 1440 px collapsed | [Screenshot](light-1440-collapsed.png) | [Screenshot](dark-1440-collapsed.png) |
| 390 px closed | [Screenshot](light-390.png) | [Screenshot](dark-390.png) |
| 390 px navigation sheet | [Screenshot](light-390-navigation.png) | [Screenshot](dark-390-navigation.png) |

All 10 brand regression cases passed at 390, 768, 1024, 1440 and 1920 px with
reduced motion enabled. The cases checked horizontal overflow, theme
persistence, the exact primary color, local fonts, desktop collapse and
expansion, and mobile keyboard opening, dismissal and focus restoration. An
axe color-contrast check on the Appearance shell found no violations at the
tested widths and themes.
