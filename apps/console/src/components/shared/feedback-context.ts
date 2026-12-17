import { createContext } from 'react';
export interface Confirmation {
	title: string;
	message: string;
	action: () => void | Promise<void>;
	label?: string;
}
export type FeedbackTone = 'success' | 'error' | 'info';
export const Feedback = createContext<{
	confirm: (value: Confirmation) => void;
	run: (action: () => void | Promise<unknown>, message?: string) => Promise<boolean>;
	notify: (message: string, tone?: FeedbackTone) => void;
	notifyError?: (message: string) => void;
	busy: boolean;
} | null>(null);
