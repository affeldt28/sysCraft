import { createFileRoute } from '@tanstack/react-router';
import { Empty } from '@/components/shared/ui';
export const Route = createFileRoute('/php')({
	component: () => (
		<Empty
			title="Server-wide PHP management is unavailable"
			description="Choose a supported PHP version in each WordPress website’s settings."
		/>
	),
});
