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
