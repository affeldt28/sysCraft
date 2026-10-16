import { createFileRoute } from '@tanstack/react-router';
import { PhpPage } from '@/features/php';
export const Route = createFileRoute('/php')({ component: PhpPage });
