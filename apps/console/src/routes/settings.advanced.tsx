import { createFileRoute } from '@tanstack/react-router';
import { LiveSettings } from '@/features/live';
export const Route = createFileRoute('/settings/advanced')({
	component: () => <LiveSettings section="advanced" />,
});
