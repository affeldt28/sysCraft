import { createFileRoute } from '@tanstack/react-router';
import { PhpManagement } from '@/features/php-management';

export const Route = createFileRoute('/php')({ component: PhpManagement });
