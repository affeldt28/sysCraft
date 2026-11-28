import { createFileRoute } from '@tanstack/react-router';
import { LiveSecurity } from '@/features/security-live';
export const Route = createFileRoute('/security/decisions')({
	component: () => <LiveSecurity tab="decisions" />,
});
