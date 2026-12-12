import { proContent } from '../edition';

export interface Challenge {
	id: string;
	title: string;
	category: string;
	vulnerableSnippet: string;
	ruleId: string;
	hint: string;
	xpReward: number;
	/** The code a real fix keeps, so deleting the vulnerable line does not complete the mission. */
	requiredCode: RegExp;
	/** One safe way to solve the mission, shown when reviewing it afterwards. */
	exampleFix: string;
	/** The editor language the snippet opens in. Missions are JavaScript unless they teach a config file. */
	language?: 'javascript' | 'json';
}

export function challengeLanguage(challenge: Challenge): 'javascript' | 'json' {
	return challenge.language ?? 'javascript';
}

/** Challenge missions are a Pro feature, so the free edition has none. */
export const challengeDefinitions: Challenge[] = proContent.challenges;

/**
 * The mission that practises the rule behind a finding, so a real finding leads straight to a lesson on it.
 * An unfinished mission comes first; a finished one is still offered, as a replay.
 */
export function practiceChallengeFor(ruleId: string, completedIds: readonly string[], challenges: readonly Challenge[] = challengeDefinitions): Challenge | undefined {
	const matching = challenges.filter((challenge) => challenge.ruleId === ruleId);
	return matching.find((challenge) => !completedIds.includes(challenge.id)) ?? matching[0];
}
