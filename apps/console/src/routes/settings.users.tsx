import { createFileRoute } from '@tanstack/react-router';
import { UsersAndRolesPage } from '@/features/users-roles';
export const Route = createFileRoute('/settings/users')({ component: UsersAndRolesPage });
