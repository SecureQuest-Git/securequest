import { Rule, RuleFinding } from './types';

const regexLiteralPattern = /\/((?:\\.|[^/\\\r\n])*)\/([dgimsuvy]*)/g;
const regExpCallPattern = /\bRegExp\s*\(\s*([\'"`])((?:\\.|(?!\1)[^\\\r\n])*)\1/g;
// The text before the first quantifier (or `|`) excludes that character, so there is only one way to split
// the group and matching stays linear. A shared class on both sides let `(` + many `+` take seconds to check.
const nestedQuantifierPattern = /\((?:\\.|[^()\\+*])*[+*](?:\\.|[^()\\])*\)(?:[+*]|\{\d+,\d*\})/;
const quantifiedAlternationPattern = /\((?:\\.|[^()\\|])*\|(?:\\.|[^()\\])*\)(?:[+*]|\{\d+,\d*\})/;

function finding(index: number, length: number, pattern: string): RuleFinding | undefined {
	if (nestedQuantifierPattern.test(pattern)) {
		return {
			index,
			length,
			message: 'Potential catastrophic backtracking: nested quantified groups in regular expression.',
			xp: 10,
		};
	}

	if (quantifiedAlternationPattern.test(pattern)) {
		return {
			index,
			length,
			message: 'Potential catastrophic backtracking: quantified alternation in regular expression.',
			xp: 10,
		};
	}

	return undefined;
}

export const unsafeRegexRule: Rule = {
	id: 'unsafe-regex',
	xpReward: 10,
	tier: 'free',
	explanation: 'Remove nested quantifiers and overlapping alternatives so crafted input cannot trigger catastrophic backtracking.',
	scan(text) {
		const findings: RuleFinding[] = [];

		for (const match of text.matchAll(regexLiteralPattern)) {
			const result = finding(match.index ?? 0, match[0].length, match[1]);
			if (result) {
				findings.push(result);
			}
		}

		for (const match of text.matchAll(regExpCallPattern)) {
			const result = finding(match.index ?? 0, match[0].length, match[2]);
			if (result) {
				findings.push(result);
			}
		}

		return findings;
	},
	detect(document) {
		return unsafeRegexRule.scan(document.getText());
	},
};