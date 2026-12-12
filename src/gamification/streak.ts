/** The saved streak fields of the player's state. */
export interface StreakFields {
	/** Days in a row, ending on streakLastDate, with at least one fix or solved mission. */
	streakDays?: number;
	/** The last day that counted, as YYYY-MM-DD in the player's own time zone. */
	streakLastDate?: string;
	/** The longest streak so far. */
	bestStreak?: number;
}

export type StreakStatus =
	/** Today already counts. */
	| 'active'
	/** Yesterday counted, today does not yet: one fix today keeps it going. */
	| 'at-risk'
	/** No streak running. */
	| 'none';

export interface StreakView {
	days: number;
	best: number;
	status: StreakStatus;
}

export const FLAME_ICON = [
	'00010000',
	'00011000',
	'00111000',
	'01111100',
	'01110110',
	'11100111',
	'11100111',
	'01111110',
];

/**
 * Today as YYYY-MM-DD in the player's own time zone, so a fix late in the evening counts for the evening it was made.
 * Every daily reset (streaks, quests, the XP cap, the free suggestion limit) uses this day, starting at local midnight.
 */
export function localDateString(date: Date = new Date()): string {
	const month = String(date.getMonth() + 1).padStart(2, '0');
	const day = String(date.getDate()).padStart(2, '0');
	return `${date.getFullYear()}-${month}-${day}`;
}

/** The calendar day before a YYYY-MM-DD date. */
export function previousDay(day: string): string {
	const date = new Date(`${day}T00:00:00Z`);
	date.setUTCDate(date.getUTCDate() - 1);
	return date.toISOString().slice(0, 10);
}

/** The streak after a day with a fix or a solved mission. Counting the same day twice changes nothing. */
export function extendStreak(state: StreakFields, today: string = localDateString()): Required<StreakFields> {
	const days = state.streakDays ?? 0;
	const best = state.bestStreak ?? 0;
	if (state.streakLastDate === today && days > 0) {
		return { streakDays: days, streakLastDate: today, bestStreak: Math.max(best, days) };
	}
	const next = state.streakLastDate === previousDay(today) ? days + 1 : 1;
	return { streakDays: next, streakLastDate: today, bestStreak: Math.max(best, next) };
}

/** The streak as it stands today: one that missed a whole day shows as none, though the saved count waits for the next fix. */
export function streakView(state: StreakFields, today: string = localDateString()): StreakView {
	const days = state.streakDays ?? 0;
	const best = state.bestStreak ?? 0;
	if (days > 0 && state.streakLastDate === today) {
		return { days, best, status: 'active' };
	}
	if (days > 0 && state.streakLastDate === previousDay(today)) {
		return { days, best, status: 'at-risk' };
	}
	return { days: 0, best, status: 'none' };
}
