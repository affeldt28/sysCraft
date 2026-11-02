import { createFileRoute } from '@tanstack/react-router';
import { SecurityPage } from '@/features/security';
export const Route = createFileRoute('/security/appsec')({ component: Page });
function Page() {
	return <SecurityPage tab="appsec" />;
}
