import { OWASP } from './owasp';
import { Rule } from './types';

// An empty document.write() writes nothing: written that way it's text naming the function, not a call.
const xssSinkPattern = /(?:\.(?:innerHTML|outerHTML)\s*\+?=(?!=)(?!\s*(['"`])[^'"`$\n]*\1\s*(?:[;,)}]|$)))|document\.write(?:ln)?\s*\((?!\s*\))|dangerouslySetInnerHTML\s*=|\.insertAdjacentHTML\s*\(|\.createContextualFragment\s*\(/gm;

export const xssSinkRule: Rule = {
	id: 'xss-sink',
	xpReward: 20,
	tier: 'free',
	owaspCategory: OWASP.injection,
	explanation: 'Avoid inserting untrusted strings as HTML; use textContent or a vetted sanitizer.',
	scan(text) {
		return Array.from(text.matchAll(new RegExp(xssSinkPattern.source, xssSinkPattern.flags)), (match) => ({
			index: match.index ?? 0,
			length: match[0].length,
			message: 'Unsafe HTML output sink detected.',
			xp: 20,
		}));
	},
	detect(document) {
		return xssSinkRule.scan(document.getText());
	},
};
