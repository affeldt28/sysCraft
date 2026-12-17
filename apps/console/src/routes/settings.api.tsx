import { createFileRoute } from '@tanstack/react-router';
import { LiveSettings } from '@/features/live';
export const Route = createFileRoute('/settings/api')({
	component: () => <LiveSettings section="api" />,
});
