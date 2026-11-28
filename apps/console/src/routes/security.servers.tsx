import { createFileRoute } from '@tanstack/react-router';
import { LiveSecurity } from '@/features/security-live';
export const Route = createFileRoute('/security/servers')({
	component: () => <LiveSecurity tab="servers" />,
});
