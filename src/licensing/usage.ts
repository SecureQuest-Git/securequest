import { createHash } from 'node:crypto';
import * as vscode from 'vscode';
import { getTodayString } from '../gamification/quests';

const USAGE_STATE_KEY = 'be.dailyUsage';
export const FREE_DAILY_SUGGESTION_LIMIT = 15;

interface UsageState {
	date: string;
	suggestionsShown: number;
	/** Finding keys already counted today, by hashed document URI, so reloading the window doesn't count them again. */
	seen?: Record<string, string[]>;
}

const DEFAULT_USAGE: UsageState = { date: '', suggestionsShown: 0 };

function documentId(documentUri: string): string {
	return createHash('sha256').update(documentUri).digest('hex').slice(0, 24);
}

export function createUsageStore(context: vscode.ExtensionContext) {
	function readUsage(): UsageState {
		const stored = context.globalState.get<UsageState>(USAGE_STATE_KEY, DEFAULT_USAGE);
		const today = getTodayString();
		return stored.date === today ? stored : { date: today, suggestionsShown: 0 };
	}

	return {
		getRemainingFree(): number {
			return Math.max(0, FREE_DAILY_SUGGESTION_LIMIT - readUsage().suggestionsShown);
		},
		getShownToday(): number {
			return readUsage().suggestionsShown;
		},
		getSeenToday(documentUri: string): Set<string> {
			return new Set(readUsage().seen?.[documentId(documentUri)]);
		},
		/** Counts the new suggestions and remembers every finding key seen in the document. */
		async recordSuggestionsShown(documentUri: string, seenKeys: Iterable<string>, newCount: number): Promise<void> {
			const usage = readUsage();
			await context.globalState.update(USAGE_STATE_KEY, {
				date: usage.date,
				suggestionsShown: usage.suggestionsShown + newCount,
				seen: { ...usage.seen, [documentId(documentUri)]: [...seenKeys] },
			});
		},
	};
}

export type UsageStore = ReturnType<typeof createUsageStore>;
