import { rules } from '../rules';
import { getOwaspUrl } from '../rules/owasp';
import type { ChallengeSolution } from '../state/store';
import { Challenge, challengeLanguage } from './challenges';

export const CHALLENGE_REVIEW_SCHEME = 'securequest-review';

/** A fence longer than any backtick run in the code, so the player's own code cannot end the block early. */
function codeBlock(code: string, language: string): string {
	const longestRun = Math.max(0, ...(code.match(/`+/g) ?? []).map((run) => run.length));
	const fence = '`'.repeat(Math.max(3, longestRun + 1));
	return `${fence}${language}\n${code.trimEnd()}\n${fence}`;
}

/** Hints and rule explanations are plain text: unescaped, Markdown would hide a tag such as <script>. */
function escapeMarkdown(text: string): string {
	return text.replace(/[\\`*_<>]/g, '\\$&');
}

function formatDate(iso: string): string {
	const date = new Date(iso);
	return Number.isNaN(date.getTime()) ? iso : date.toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' });
}

/** The Markdown page shown when a player reviews a mission they have finished. */
export function buildChallengeReview(challenge: Challenge, solution: ChallengeSolution | undefined): string {
	const rule = rules.find((entry) => entry.id === challenge.ruleId);
	const owaspUrl = getOwaspUrl(challenge.category);
	const category = owaspUrl ? `[${challenge.category}](${owaspUrl})` : challenge.category;
	const lines = [
		`# Mission review: ${challenge.title}`,
		'',
		`**Category:** ${category}  `,
		`**Reward:** ${challenge.xpReward} XP${solution ? `  \n**Completed:** ${formatDate(solution.completedAt)}` : ''}`,
		'',
		'## The vulnerable code',
		'',
		codeBlock(challenge.vulnerableSnippet, challengeLanguage(challenge)),
		'',
		'## Why it was risky',
		'',
		challenge.whyRisky,
		'',
		'## The hint',
		'',
		escapeMarkdown(challenge.hint),
		'',
		'## Your fix',
		'',
		solution
			? codeBlock(solution.code, challengeLanguage(challenge))
			: '_This mission was finished before SecureQuest saved fixes. Replay it to keep a copy of your fix here._',
		'',
		'## One safe way to fix it',
		'',
		codeBlock(challenge.exampleFix, challengeLanguage(challenge)),
		'',
		'### Why this fix works',
		'',
		challenge.whyFixWorks,
		'',
		// A rule's explanation is general advice on fixing it, so it belongs with the fix, not the risk.
		...(rule?.explanation ? [`**In general:** ${escapeMarkdown(rule.explanation)}`, ''] : []),
		'There is usually more than one good answer. Any fix that removes the risky pattern and keeps the code working passes.',
		'',
	];
	return lines.join('\n');
}
