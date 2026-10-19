import { createFileRoute } from '@tanstack/react-router';
import { Proxies } from '@/features/proxy';
export const Route = createFileRoute('/proxy/')({ component: Proxies });
