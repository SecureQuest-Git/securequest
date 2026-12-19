import { Rule, RuleFinding } from './types';

const regexLiteralPattern = /\/((?:\\.|[^/\\\r\n])*)\/([dgimsuvy]*)/g;
const regExpCallPattern = /\bRegExp\s*\(\s*([\'"`])((?:\\.|(?!\1)[^\\\r\n])*)\1/g;
// The text before the first quantifier (or `|`) excludes that character, so there is only one way to split
// the group and matching stays linear. A shared class on both sides let `(` + many `+` take seconds to check.
const nestedQuantifierPattern = /\((?:\\.|[^()\\+*])*[+*](?:\\.|[^()\\])*\)(?:[+*]|\{\d+,\d*\})/;
const quantifiedAlternationPattern = /\((?:\\.|[^()\\|])*\|(?:\\.|[^()\\])*\)(?:[+*]|\{\d+,\d*\})/;
const nestedQuantifierGroups = new RegExp(nestedQuantifierPattern.source, 'g');

/**
 * Splits a group body (no parentheses inside) into the atoms that can consume a character. Quantifiers and
 * anchors are dropped. Returns undefined for anything this check does not model, so the group stays flagged.
 */
function atoms(body: string): string[] | undefined {
	const result: string[] = [];
	for (let i = 0; i < body.length; i++) {
		const char = body[i];
		if (char === '\\') {
			const next = body[i + 1];
			if (next === undefined || /[pPuxck0-9bB]/.test(next)) {
				return undefined;
			}
			result.push(char + next);
			i++;
		} else if (char === '[') {
			let end = i + 1;
			if (body[end] === '^') {
				end++;
			}
			if (body[end] === ']') {
				end++;
			}
			while (end < body.length && body[end] !== ']') {
				end += body[end] === '\\' ? 2 : 1;
			}
			if (end >= body.length) {
				return undefined;
			}
			result.push(body.slice(i, end + 1));
			i = end;
		} else if (char === '{') {
			const quantifier = /^\{\d+(?:,\d*)?\}/.exec(body.slice(i));
			if (!quantifier) {
				return undefined;
			}
			i += quantifier[0].length - 1;
		} else if (char === '|') {
			return undefined;
		} else if (!'+*?^$'.includes(char)) {
			result.push(char);
		}
	}
	return result;
}

/**
 * A quantified group is safe when every repetition must start with a fixed character that nothing else in the
 * group can match, as with the `-` in the slug pattern `^[a-z]+(-[a-z]+)*$`. The input can then be split into
 * repetitions in only one way, so there is no catastrophic backtracking.
 */
function hasUnambiguousDelimiter(group: string): boolean {
	let body = group.slice(1, group.lastIndexOf(')'));
	const prefix = /^\?(?::|<[A-Za-z_$][\w$]*>)/.exec(body);
	if (prefix) {
		body = body.slice(prefix[0].length);
	} else if (body.startsWith('?')) {
		return false;
	}

	const parts = atoms(body);
	if (!parts || parts.length < 2 || !body.startsWith(parts[0]) || /[+*?{]/.test(body[parts[0].length] ?? '')) {
		return false;
	}
	const [first, ...rest] = parts;
	if (first === '.' || first.startsWith('[') || /^\\[A-Za-z]$/.test(first)) {
		return false;
	}
	const delimiter = first.length === 2 ? first[1] : first;
	return rest.every((atom) => {
		try {
			return atom !== first && !new RegExp(atom, 'i').test(delimiter);
		} catch {
			return false;
		}
	});
}

function hasNestedQuantifier(pattern: string): boolean {
	for (const match of pattern.matchAll(nestedQuantifierGroups)) {
		if (!hasUnambiguousDelimiter(match[0])) {
			return true;
		}
	}
	return false;
}

function finding(index: number, length: number, pattern: string): RuleFinding | undefined {
	if (hasNestedQuantifier(pattern)) {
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