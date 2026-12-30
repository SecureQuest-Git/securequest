import { proContent } from '../edition';
import type { FileKind } from '../engine/fileKinds';

/** The editor languages a mission can open in. */
export type ChallengeLanguage = 'javascript' | 'json' | 'yaml' | 'dockerfile' | 'terraform' | 'html';

export interface Challenge {
	id: string;
	title: string;
	category: string;
	vulnerableSnippet: string;
	/** What an attacker could do with the vulnerable code, in Markdown. Shown when reviewing the mission. */
	whyRisky: string;
	ruleId: string;
	hint: string;
	xpReward: number;
	/** The code a real fix keeps, so deleting the vulnerable line does not complete the mission. */
	requiredCode: RegExp;
	/** One safe way to solve the mission, shown when reviewing it afterwards. */
	exampleFix: string;
	/** Why `exampleFix` stops that attack, in Markdown, covering the parts of the code that matter. */
	whyFixWorks: string;
	/** The editor language the snippet opens in. Missions are JavaScript unless they teach a config file. */
	language?: ChallengeLanguage;
	/**
	 * The kind of file the mission stands for. A mission opens in an untitled editor, which has no file name to
	 * classify it by, so an untitled YAML buffer would otherwise get the generic config rules and never the
	 * GitHub Actions ones. Left out, the document is classified as usual.
	 */
	fileKind?: FileKind;
}

export function challengeLanguage(challenge: Challenge): ChallengeLanguage {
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
