import { TOKEN_FORMATS } from './tokenFormats';
import { OWASP } from './owasp';
import { Rule, RuleFinding } from './types';

/**
 * A secret assigned to a name that is, or ends in, a secret word: `password`, but also `cookieSecret`,
 * `cryptoKey` or `DB_PASSWORD`. Group 1 is the start of the name, group 2 the secret word, group 3 the value.
 * The name is read at most 40 characters before the word, so a long identifier can't make it slow.
 */
const secretPattern = /(?<![\w$])([\w$]{0,40}?)(api[_-]?key|token|secret|password|passwd|(?:crypto|encryption|signing|private|session|master|hmac)[_-]?key)(?![\w$])\s*[:=]\s*[\'"`]([^\'"`\r\n]{8,})[\'"`]/gi;
const BARE_SECRET_WORD = /^(?:api[_-]?key|token|secret|password)$/i;

/**
 * A longer name catches more secrets, and more look-alikes: `RESET_PASSWORD = '/reset-password'`, a
 * `csrfToken: '{{csrftoken}}'` placeholder, an environment variable's name or a sentence. Those are skipped.
 */
function looksLikeSecretValue(name: string, value: string): boolean {
	if (/\s|\{\{|\$\{|<%/.test(value) || /^[/.]/.test(value) || /^[A-Z][A-Z0-9_]+$/.test(value)) {
		return false;
	}
	const letters = (text: string) => text.toLowerCase().replace(/[^a-z0-9]/g, '');
	return !letters(name).includes(letters(value));
}
/** Keys whose format gives them away, such as AWS, GitHub and Stripe keys, whatever the variable is called. */
const knownTokenPattern = new RegExp(TOKEN_FORMATS.source, 'g');
/**
 * A private key needs key data after the header. Code that only mentions the header, such as a check for
 * `'-----BEGIN PRIVATE KEY-----'`, holds no secret. In source, the line breaks are often written as `\n`.
 */
const privateKeyPattern = /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----(?:\\[rn]|\s)+[A-Za-z0-9+/=]{32}/g;

function overlaps(findings: RuleFinding[], index: number, length: number): boolean {
	return findings.some((finding) => index < (finding.index ?? 0) + (finding.length ?? 0) && (finding.index ?? 0) < index + length);
}

export const hardcodedSecretsRule: Rule = {
	id: 'hardcoded-secret',
	xpReward: 10,
	tier: 'free',
	owaspCategory: OWASP.authenticationFailures,
	explanation: 'Load secrets from the environment or a secrets manager, and rotate any value that has been committed.',
	scan(text) {
		const findings: RuleFinding[] = Array.from(text.matchAll(secretPattern))
			// A bare `password = '...'` is flagged as before; longer names are checked.
			// A value with ${ } in it is built at runtime, such as SQL text "password = '${hash}'", not a literal.
			.filter(([, , , value]) => !value.includes('${'))
			.filter(([, prefix, word, value]) => (prefix === '' && BARE_SECRET_WORD.test(word)) || looksLikeSecretValue(prefix + word, value))
			.map((match) => ({
				index: match.index ?? 0,
				length: match[0].length,
				message: 'Possible hardcoded secret detected.',
				// Renaming the variable doesn't fix a leak: the value has to leave the file.
				evidence: match[3],
				xp: 10,
			}));
		const formatted = [
			...Array.from(text.matchAll(knownTokenPattern), (match) => ({ match, message: 'Hardcoded credential detected: this looks like a real API key or access token.' })),
			...Array.from(text.matchAll(privateKeyPattern), (match) => ({ match, message: 'Hardcoded private key detected.' })),
		];
		for (const { match, message } of formatted) {
			const index = match.index ?? 0;
			// A token already flagged through its variable name is one finding, not two.
			if (!overlaps(findings, index, match[0].length)) {
				findings.push({ index, length: match[0].length, message, evidence: match[0], xp: 10 });
			}
		}
		return findings.sort((left, right) => (left.index ?? 0) - (right.index ?? 0));
	},
	detect(document) {
		return hardcodedSecretsRule.scan(document.getText());
	},
};
