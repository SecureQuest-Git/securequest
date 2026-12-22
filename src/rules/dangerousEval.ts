import { OWASP } from './owasp';
import { Rule } from './types';

/**
 * eval or Function, unless the call can't carry anyone's input:
 * - nothing inside: `eval()` evaluates nothing, and written that way it's almost always text naming the
 *   function, such as a lint rule's description "Disallow the use of `eval()`";
 * - only fixed strings, such as new Function('specifier', 'return import(specifier)'). The list is written
 *   without overlapping spaces, so a failed match can't backtrack exponentially, and read for at most 20
 *   strings of 1,000 characters, so many calls on one line don't each read to its end (quadratic).
 */
const ONLY_FIXED_STRINGS = String.raw`\s*(?:(['"])[^'"\\\n]{0,1000}\1\s*,\s*){0,20}(['"])[^'"\\\n]{0,1000}\2\s*\)`;
const dangerousEvalPattern = new RegExp(
	String.raw`\b(?:eval|(?:new\s+)?Function)\s*\((?!\s*\))(?!${ONLY_FIXED_STRINGS})|\b(?:setTimeout|setInterval)\s*\(\s*['"\x60]`,
	'g'
);

export const dangerousEvalRule: Rule = {
	id: 'dangerous-eval',
	xpReward: 20,
	tier: 'free',
	owaspCategory: OWASP.injection,
	explanation: 'Replace string evaluation with explicit logic, such as a function reference or a lookup table.',
	scan(text) {
		return Array.from(text.matchAll(dangerousEvalPattern), (match) => ({
			index: match.index ?? 0,
			length: match[0].length,
			message: 'Dynamic code execution (eval/Function/string-timer) can lead to code injection — avoid evaluating strings as code.',
			xp: 20,
		}));
	},
	detect(document) {
		return dangerousEvalRule.scan(document.getText());
	},
};