import { createFileRoute } from '@tanstack/react-router';
import { LiveAudit } from '@/features/live';
export const Route = createFileRoute('/activity')({ component: LiveAudit });
