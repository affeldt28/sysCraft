# Tailwind migration review

The screenshots show the live Appearance settings page against a disposable
PostgreSQL test database. The visible administrator belongs to the test fixture.

| State | Light | Dark |
| --- | --- | --- |
| Desktop, 1440 px | [Screenshot](light-1440.png) | [Screenshot](dark-1440.png) |
| Mobile, 390 px | [Screenshot](light-390.png) | [Screenshot](dark-390.png) |
| Mobile navigation with keyboard focus | [Screenshot](light-390-navigation.png) | [Screenshot](dark-390-navigation.png) |

The Chromium brand matrix covers 390, 768, 1024, 1440 and 1920 px in both themes
with reduced motion enabled. It checks overflow, theme persistence, fonts,
primary color, desktop sidebar collapse, and mobile navigation with a visible
focus outline and focus restoration. Axe checks color contrast on the live
Appearance page.
