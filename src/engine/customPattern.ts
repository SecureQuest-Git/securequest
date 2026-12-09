import * as vm from 'node:vm';

/** How long one team rule may spend on one copy of a document before it is skipped. */
export const CUSTOM_RULE_TIMEOUT_MS = 250;

/**
 * Runs a team rule with a hard time limit. `isRiskyCustomPattern` catches nested repetition, but patterns
 * such as `\s*\s*\s*x` are still slow on long input, and only an interruptible run bounds every pattern.
 * Throws if the pattern is invalid or the limit is reached.
 */
export function matchWithTimeout(
	pattern: string,
	flags: string,
	text: string,
	timeoutMs: number = CUSTOM_RULE_TIMEOUT_MS
): Array<{ index: number; length: number }> {
	const context = vm.createContext({ pattern, flags, text });
	const found = vm.runInContext(
		'Array.from(text.matchAll(new RegExp(pattern, flags)), (match) => [match.index, match[0].length])',
		context,
		{ timeout: timeoutMs }
	) as Array<[number, number]>;
	return Array.from(found, ([index, length]) => ({ index, length }));
}

/** Backreferences and lookaround (and named groups, which start like lookbehind) are never accepted. */
const UNSUPPORTED = /\\[1-9]|\\k<|\(\?[=!<]/;

/**
 * Team rules come from `.securequest.json` in the workspace and run synchronously in the extension host,
 * so a pattern that backtracks catastrophically would freeze it on every save. This rejects any group that
 * repeats something which can itself repeat or branch, at any depth: `(a+)+`, `((a+))+`, `((a|aa))*`,
 * `(a*){2,}`. It is deliberately conservative and does not try to prove a pattern safe.
 */
export function isRiskyCustomPattern(pattern: string): boolean {
	if (UNSUPPORTED.test(pattern)) {
		return true;
	}
	// One entry per open group: whether anything inside it repeats or branches.
	const groups: boolean[] = [];
	const markInnermost = () => {
		if (groups.length > 0) {
			groups[groups.length - 1] = true;
		}
	};
	let inClass = false;
	let previousWasRepeatingGroup = false;
	for (let index = 0; index < pattern.length; index += 1) {
		const character = pattern[index];
		if (character === '\\') {
			index += 1;
			previousWasRepeatingGroup = false;
			continue;
		}
		if (inClass) {
			inClass = character !== ']';
			continue;
		}
		switch (character) {
			case '[':
				inClass = true;
				previousWasRepeatingGroup = false;
				break;
			case '(':
				groups.push(false);
				previousWasRepeatingGroup = false;
				break;
			case ')': {
				const repeatsInside = groups.pop() ?? false;
				if (repeatsInside) {
					markInnermost();
				}
				previousWasRepeatingGroup = repeatsInside;
				break;
			}
			case '|':
				markInnermost();
				previousWasRepeatingGroup = false;
				break;
			case '*':
			case '+':
			case '{':
				if (previousWasRepeatingGroup) {
					return true;
				}
				markInnermost();
				previousWasRepeatingGroup = false;
				break;
			default:
				previousWasRepeatingGroup = false;
		}
	}
	return false;
}
