import { createFileRoute } from '@tanstack/react-router';
import { LiveSecurityNotifications } from '@/features/security-notifications';
export const Route = createFileRoute('/notifications')({ component: LiveSecurityNotifications });
