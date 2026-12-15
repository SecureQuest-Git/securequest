import * as vscode from 'vscode';
import { getNewlyUnlockedBadges } from '../gamification/badges';
import { QuestProgress, QuestTemplate, getTodayString, pickDailyQuests } from '../gamification/quests';
import { extendStreak, StreakFields } from '../gamification/streak';

const STATE_KEY = 'be.playerState';
const CUSTOM_QUESTS_KEY = 'be.customQuests';
export const XP_PER_LEVEL = 300;
/** A real cleanup day stays well under this, and it limits what writing and deleting fake findings can earn. */
export const DAILY_FIX_XP_CAP = 300;
const MAX_REWARDED_KEYS = 5000;
/** Windows see each other's saves within about 300 ms (measured), so by now a lost save shows. */
const RECHECK_AFTER_MS = 1000;
const MAX_RESTORES = 5;

export interface PlayerState extends StreakFields {
	xp: number;
	level: number;
	vulnerabilitiesFixed: number;
	fixedByRule: Record<string, number>;
	badges: string[];
	dailyQuestsDate: string;
	dailyQuests: QuestProgress[];
	dailyFixedByRule: Record<string, number>;
	dailyFixXP?: number;
	rewardedFindingKeys?: string[];
	completedChallengeIds?: string[];
	/** The code that solved each mission and when, so it can be reviewed later. Older completions have no entry. */
	challengeSolutions?: Record<string, ChallengeSolution>;
	/** Fixes for the professional report. Unlike fixedByRule, these keep counting past the daily XP cap. */
	reportFixedByRule?: Record<string, number>;
	reportedFixKeys?: string[];
}

export interface ChallengeSolution {
	code: string;
	/** An ISO timestamp. */
	completedAt: string;
}

/** Long enough for any real mission fix, short enough that pasting a large file cannot bloat saved state. */
export const MAX_SOLUTION_CHARS = 4000;

export function reportedFixes(state: PlayerState): Record<string, number> {
	return state.reportFixedByRule ?? state.fixedByRule;
}

const DEFAULT_STATE: PlayerState = {
	xp: 0,
	level: 1,
	vulnerabilitiesFixed: 0,
	fixedByRule: {},
	badges: [],
	dailyQuestsDate: '',
	dailyQuests: [],
	dailyFixedByRule: {},
	dailyFixXP: 0,
	rewardedFindingKeys: [],
	completedChallengeIds: [],
};

export interface FixEvent {
	ruleId: string;
	xp: number;
	key?: string;
}

export interface RecordFixesResult {
	newBadges: string[];
	xpAwarded: number;
	questsCompleted: number;
	cappedFixes?: number;
}

function rollOverQuestsIfNeeded(state: PlayerState, customQuests: QuestTemplate[] = []): PlayerState {
	const today = getTodayString();
	if (state.dailyQuestsDate === today) {
		return state;
	}
	return {
		...state,
		dailyQuestsDate: today,
		dailyQuests: pickDailyQuests(customQuests),
		dailyFixedByRule: {},
		dailyFixXP: 0,
	};
}

export interface StateStore {
	getState(): PlayerState;
	recordFixes(fixes: FixEvent[]): Thenable<RecordFixesResult>;
	resetAll(): Thenable<void>;
	addCustomQuest(quest: QuestTemplate): Thenable<void>;
	/** Awards XP only the first time. Passing the solving code saves it for review, and a replay replaces it. */
	completeChallenge(challengeId: string, xp: number, solution?: string): Thenable<RecordFixesResult>;
}

export interface StateStoreOptions {
	/** Called after progress that another window overwrote has been added back. */
	onRestored?(): void;
	recheckAfterMs?: number;
}

export function createStateStore(context: vscode.ExtensionContext, options: StateStoreOptions = {}): StateStore {
	const recheckAfterMs = options.recheckAfterMs ?? RECHECK_AFTER_MS;
	let resets = 0;

	function readState(): PlayerState {
		return context.globalState.get<PlayerState>(STATE_KEY, DEFAULT_STATE);
	}

	function writeState(state: PlayerState): Thenable<void> {
		return context.globalState.update(STATE_KEY, state);
	}

	function readCustomQuests(): QuestTemplate[] {
		return context.globalState.get<QuestTemplate[]>(CUSTOM_QUESTS_KEY, []);
	}

	function withDefaults(state: PlayerState): PlayerState {
		return { ...DEFAULT_STATE, ...state };
	}

	/**
	 * Every window saves its own copy of all saved state, so two windows saving at the same moment lose one of
	 * the saves. This looks again once the windows have synced, and repeats the change if it's gone. `redo` must
	 * be safe to repeat. The random part keeps two windows from restoring at the same moment and colliding again.
	 */
	function restoreIfLost(isSaved: () => boolean, redo: () => Thenable<unknown>, restoresLeft = MAX_RESTORES): void {
		const resetsBefore = resets;
		setTimeout(() => {
			if (resets !== resetsBefore || isSaved()) {
				return;
			}
			void redo().then(() => {
				options.onRestored?.();
				if (restoresLeft > 1) {
					restoreIfLost(isSaved, redo, restoresLeft - 1);
				}
			});
		}, recheckAfterMs * (1 + Math.random() / 2));
	}

	const store: StateStore = {
		getState() {
			const stored = withDefaults(readState());
			const rolled = rollOverQuestsIfNeeded(stored, readCustomQuests());
			if (rolled !== stored) {
				void writeState(rolled);
			}
			return rolled;
		},

		recordFixes(events) {
			const result = applyFixes(events);
			const { rewardedFindingKeys, reportedFixKeys } = readState();
			const keysIn = (saved: string[] = []) => {
				const all = new Set(saved);
				return events.flatMap(({ key }) => (key && all.has(key) ? [key] : []));
			};
			const rewarded = keysIn(rewardedFindingKeys);
			const reported = keysIn(reportedFixKeys);
			restoreIfLost(
				() => {
					const state = readState();
					return keysIn(state.rewardedFindingKeys).length >= rewarded.length && keysIn(state.reportedFixKeys).length >= reported.length;
				},
				// Fixes without a key can't be told apart from ones already saved, so they aren't repeated.
				() => applyFixes(events.filter((fix) => fix.key))
			);
			return result;
		},

		resetAll() {
			resets += 1;
			return writeState(DEFAULT_STATE);
		},

		async addCustomQuest(quest) {
			await applyCustomQuest(quest);
			restoreIfLost(() => readCustomQuests().some(({ id }) => id === quest.id), () => applyCustomQuest(quest));
		},

		completeChallenge(challengeId, xp, solution) {
			const result = applyChallenge(challengeId, xp, solution);
			const completedAt = readState().challengeSolutions?.[challengeId]?.completedAt;
			restoreIfLost(
				() => {
					const state = readState();
					// A later solution from another window is newer, so it stays.
					return (state.completedChallengeIds ?? []).includes(challengeId)
						&& (completedAt === undefined || (state.challengeSolutions?.[challengeId]?.completedAt ?? '') >= completedAt);
				},
				() => applyChallenge(challengeId, xp, solution)
			);
			return result;
		},
	};

	function applyFixes(events: FixEvent[]): Thenable<RecordFixesResult> {
		// One NaN would spread to the total and wipe the player's XP when it's saved.
		const fixes = events.map((fix) => ({ ...fix, xp: Number.isFinite(fix.xp) ? fix.xp : 0 }));
		const state = rollOverQuestsIfNeeded(withDefaults(readState()), readCustomQuests());
		const rewardedKeys = new Set(state.rewardedFindingKeys ?? []);
		const eligibleFixes: FixEvent[] = [];
		const reportedKeys = new Set(state.reportedFixKeys ?? state.rewardedFindingKeys ?? []);
		const reportFixedByRule = { ...reportedFixes(state) };
		let dailyFixXP = state.dailyFixXP ?? 0;
		let cappedFixes = 0;
		for (const fix of fixes) {
			if (!fix.key || !reportedKeys.has(fix.key)) {
				reportFixedByRule[fix.ruleId] = (reportFixedByRule[fix.ruleId] ?? 0) + 1;
				if (fix.key) {
					reportedKeys.add(fix.key);
				}
			}
			if (fix.key && rewardedKeys.has(fix.key)) {
				continue;
			}
			if (dailyFixXP >= DAILY_FIX_XP_CAP) {
				cappedFixes += 1;
			} else {
				eligibleFixes.push(fix);
				dailyFixXP += fix.xp;
				if (fix.key) {
					rewardedKeys.add(fix.key);
				}
			}
		}
		let xpAwarded = eligibleFixes.reduce((sum, fix) => sum + fix.xp, 0);
		const nextState: PlayerState = {
			...state,
			vulnerabilitiesFixed: state.vulnerabilitiesFixed + eligibleFixes.length,
			fixedByRule: { ...state.fixedByRule },
			badges: [...state.badges],
			dailyFixedByRule: { ...state.dailyFixedByRule },
			dailyFixXP,
			rewardedFindingKeys: [...rewardedKeys].slice(-MAX_REWARDED_KEYS),
			reportFixedByRule,
			reportedFixKeys: [...reportedKeys].slice(-MAX_REWARDED_KEYS),
			completedChallengeIds: [...(state.completedChallengeIds ?? [])],
			dailyQuests: state.dailyQuests.map((quest) => ({ ...quest })),
			// Only a fix not already rewarded counts, so re-saving an old fix cannot keep a streak alive.
			...(eligibleFixes.length > 0 || cappedFixes > 0 ? extendStreak(state) : {}),
		};

		for (const fix of eligibleFixes) {
			nextState.fixedByRule[fix.ruleId] = (nextState.fixedByRule[fix.ruleId] ?? 0) + 1;
			nextState.dailyFixedByRule[fix.ruleId] = (nextState.dailyFixedByRule[fix.ruleId] ?? 0) + 1;
		}

		let questsCompleted = 0;
		for (const quest of nextState.dailyQuests) {
			if (quest.completed) {
				continue;
			}
			quest.progress = nextState.dailyFixedByRule[quest.ruleId] ?? 0;
			if (quest.progress >= quest.target) {
				quest.completed = true;
				xpAwarded += quest.bonusXP;
				questsCompleted += 1;
			}
		}

		nextState.xp = state.xp + xpAwarded;
		nextState.level = Math.floor(nextState.xp / XP_PER_LEVEL) + 1;
		const newlyUnlocked = getNewlyUnlockedBadges(nextState);
		nextState.badges = [...nextState.badges, ...newlyUnlocked.map((badge) => badge.id)];

		return writeState(nextState).then(() => ({
			newBadges: newlyUnlocked.map((badge) => badge.id),
			xpAwarded,
			questsCompleted,
			cappedFixes,
		}));
	}

	async function applyCustomQuest(quest: QuestTemplate): Promise<void> {
		const quests = readCustomQuests();
		const nextQuests = [...quests.filter((entry) => entry.id !== quest.id), quest];
		await context.globalState.update(CUSTOM_QUESTS_KEY, nextQuests);
		const state = rollOverQuestsIfNeeded(withDefaults(readState()), nextQuests);
		const activeQuest: QuestProgress = {
			...quest,
			progress: state.dailyFixedByRule[quest.ruleId] ?? 0,
			completed: (state.dailyFixedByRule[quest.ruleId] ?? 0) >= quest.target,
		};
		const otherQuests = state.dailyQuests.filter((entry) => entry.ruleId !== quest.ruleId).slice(0, 2);
		await writeState({ ...state, dailyQuests: [...otherQuests, activeQuest] });
	}

	function applyChallenge(challengeId: string, xp: number, solution?: string): Thenable<RecordFixesResult> {
		const state = withDefaults(readState());
		const completedIds = state.completedChallengeIds ?? [];
		const challengeSolutions = solution === undefined
			? state.challengeSolutions
			: {
				...state.challengeSolutions,
				[challengeId]: { code: solution.slice(0, MAX_SOLUTION_CHARS), completedAt: new Date().toISOString() },
			};
		if (completedIds.includes(challengeId)) {
			if (solution === undefined) {
				return Promise.resolve({ newBadges: [], xpAwarded: 0, questsCompleted: 0 });
			}
			// A replay with a new solution is real practice, so it keeps the streak going, and can earn a streak badge.
			const replayed: PlayerState = { ...state, challengeSolutions, ...extendStreak(state) };
			const replayBadges = getNewlyUnlockedBadges(replayed).map((badge) => badge.id);
			replayed.badges = [...state.badges, ...replayBadges];
			return writeState(replayed).then(() => ({ newBadges: replayBadges, xpAwarded: 0, questsCompleted: 0 }));
		}
		const nextState: PlayerState = {
			...state,
			completedChallengeIds: [...completedIds, challengeId],
			challengeSolutions,
			xp: state.xp + xp,
			badges: [...state.badges],
			...extendStreak(state),
		};
		nextState.level = Math.floor(nextState.xp / XP_PER_LEVEL) + 1;
		const newlyUnlocked = getNewlyUnlockedBadges(nextState);
		nextState.badges.push(...newlyUnlocked.map((badge) => badge.id));
		return writeState(nextState).then(() => ({
			newBadges: newlyUnlocked.map((badge) => badge.id),
			xpAwarded: xp,
			questsCompleted: 0,
		}));
	}

	return store;
}
