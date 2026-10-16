import { createFileRoute } from '@tanstack/react-router';
import { SettingsPage } from '@/features/settings';
export const Route = createFileRoute('/settings/general')({ component: Page });
function Page() {
	return <SettingsPage tab="general" />;
}
