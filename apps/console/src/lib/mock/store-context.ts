import { createContext } from 'react';
import type { MockService } from './service';
export const MockContext = createContext<MockService | null>(null);
