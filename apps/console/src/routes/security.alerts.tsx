import { createFileRoute } from '@tanstack/react-router';
import { LiveSecurity } from '@/features/security-live';
export const Route = createFileRoute('/security/alerts')({
	component: () => <LiveSecurity tab="alerts" />,
});
