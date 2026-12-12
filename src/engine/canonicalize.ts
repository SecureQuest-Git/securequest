/**
 * Rewrites source so equivalent spellings of risky code read the same way to the pattern rules:
 * `window['ev' + 'al'](x)` becomes `window.eval(x)`. Rules still scan the original text as well, so a
 * mistake here can only add a finding, never lose one. This undoes quick workarounds; it isn't a parser
 * and doesn't try to defeat deliberate obfuscation such as `atob` or computed names.
 */
export interface CanonicalText {
	text: string;
	changed: boolean;
	toOriginal(index: number): number;
}

interface Mapped {
	text: string;
	positions?: Int32Array;
}

// Rewriting is linear in practice, but there's no point spending it on bundles nobody hand-edits.
const MAX_CANONICAL_CHARS = 500_000;

const SINGLE_QUOTED = String.raw`'(?:[^'\\\n]|\\.)*'`;
const DOUBLE_QUOTED = String.raw`"(?:[^"\\\n]|\\.)*"`;
const TEMPLATE = String.raw`\x60(?:[^\x60\\]|\\[\s\S])*\x60`;
const QUOTED = `${SINGLE_QUOTED}|${DOUBLE_QUOTED}`;
/**
 * A string, template or block comment that is never closed, up to the end of its line (strings) or of the
 * file (templates and comments). Patterns try it after the closed forms. Without it, an unclosed quote made
 * the engine scan to the end of the line again from every quote after it, which is quadratic: a crafted
 * 40,000-character line took over a second. Now the unclosed part is consumed once and left unchanged.
 */
const UNCLOSED = String.raw`'(?:[^'\\\n]|\\.)*|"(?:[^"\\\n]|\\.)*|\x60(?:[^\x60\\]|\\[\s\S])*|/\*[\s\S]*`;
/** Strings with at most 500 characters inside, for declarations: only values up to that length are kept. */
const SHORT_QUOTED = String.raw`'(?:[^'\\\n]|\\.){0,500}'|"(?:[^"\\\n]|\\.){0,500}"`;
const SHORT_TEMPLATE = String.raw`\x60(?:[^\x60\\]|\\[\s\S]){0,500}\x60`;

/** Names a rule looks for, so a local alias of one can be traced back to it. */
const ALIASABLE = String.raw`document\.write|document|eval|Function|createHash|execSync|exec|localStorage|sessionStorage`;
const OBJECT_PATH = String.raw`(?:[\w$]+\.)*`;

// Group 1 is an unclosed string, template or comment, which normalizeToken leaves alone.
const TOKENS = new RegExp(`${QUOTED}|${TEMPLATE}|/\\*[\\s\\S]*?\\*/|//[^\\n]*|\\\\u[0-9a-fA-F]{4}|\\\\u\\{[0-9a-fA-F]+\\}|(${UNCLOSED})`, 'g');
const ESCAPE = /\\x([0-9a-fA-F]{2})|\\u([0-9a-fA-F]{4})|\\u\{([0-9a-fA-F]+)\}/g;
const WRAPPED_NAME = new RegExp(String.raw`\(\s*(?:\d+\s*,\s*)?${OBJECT_PATH}(${ALIASABLE})\s*\)(?=\s*\()`, 'g');
const ALIAS_DECLARATION = new RegExp(String.raw`\b(?:const|let|var)\s+([\w$]+)\s*=\s*${OBJECT_PATH}(${ALIASABLE})(?:\.bind\([^)\n]*\))?\s*(?=[;\r\n]|$)`, 'gm');
const DESTRUCTURE = /\b(?:const|let|var)\s*\{([^}\n]*)\}\s*=/g;
const NAMED_IMPORT = /\bimport\s*\{([^}\n]*)\}\s*from\b/g;
const RENAMED_MEMBER = new RegExp(String.raw`(${ALIASABLE})\s*(?::|\bas\b)\s*([\w$]+)`, 'g');
// The value is capped at 500 characters inside the quotes, so a declaration with an unclosed one costs at most that.
const STRING_DECLARATION = new RegExp(String.raw`\b(?:const|let|var)\s+([\w$]+)\s*=\s*((?:${SHORT_QUOTED}|${SHORT_TEMPLATE})(?:\s*\+[^;\n]*)?)`, 'g');
// `regex.exec(text)` is everywhere, so exec only counts as a sink when it's called bare or on child_process.
const SINK_ARGUMENT = /((?:\b(?:createHash|setTimeout|setInterval|query|execute|raw|RegExp)|(?<![.\w$])(?:exec|execSync)|\b(?:child_process|cp)\.(?:exec|execSync))\s*\(\s*)([\w$]+)(?=\s*[,)])|(\[\s*)([\w$]+)(?=\s*\])/gi;
const ASSIGNMENT = /(?<![.\w$])([\w$]+)\s*=(?![=>])/g;
const PLAIN_TEMPLATE = /`([^`'"\\$\n]*)`/g;
// Group 1 is a concatenation. A lone string or an unclosed one also matches, so the scan moves past it instead of retrying inside it.
const CONCATENATION = new RegExp(`((?:${QUOTED})(?:\\s*\\+\\s*(?:${QUOTED}))+)|${QUOTED}|${UNCLOSED}`, 'g');
const CONCATENATED_PART = new RegExp(QUOTED, 'g');
const BRACKET_ACCESS = /\[\s*(?:'([A-Za-z_$][\w$]*)'|"([A-Za-z_$][\w$]*)")\s*\]/g;
const QUOTED_KEY = /(?<=[{,]\s*)(?:'([A-Za-z_$][\w$]*)'|"([A-Za-z_$][\w$]*)")(?=\s*:)/g;
const IDENTIFIER_STRING = /^(['"])[A-Za-z_$][\w$]*\1$/;

function rewrite(state: Mapped, pattern: RegExp, replacer: (match: RegExpExecArray) => string): Mapped {
	const pieces: string[] = [];
	const positions: number[] = [];
	let cursor = 0;
	const keep = (end: number) => {
		pieces.push(state.text.slice(cursor, end));
		for (let index = cursor; index < end; index += 1) {
			positions.push(state.positions ? state.positions[index] : index);
		}
	};
	for (const match of state.text.matchAll(pattern)) {
		const next = replacer(match);
		if (next === match[0]) {
			continue;
		}
		const start = match.index;
		const last = start + match[0].length - 1;
		keep(start);
		pieces.push(next);
		for (let index = 0; index < next.length; index += 1) {
			// Same length keeps exact positions; otherwise the span maps onto the code it replaced.
			const source = next.length === match[0].length ? start + index : index === next.length - 1 ? last : start;
			positions.push(state.positions ? state.positions[source] : source);
		}
		cursor = last + 1;
	}
	if (cursor === 0 && pieces.length === 0) {
		return state;
	}
	keep(state.text.length);
	return { text: pieces.join(''), positions: Int32Array.from(positions) };
}

function decodeEscape(escape: string, ...codes: Array<string | undefined>): string {
	const hex = codes.find((code) => code !== undefined);
	const value = hex === undefined ? NaN : Number.parseInt(hex, 16);
	if (!Number.isInteger(value) || value > 0x10ffff) {
		return escape;
	}
	const character = String.fromCodePoint(value);
	// Decoding a quote or backslash would change where the string ends.
	return /^[\w$]$/.test(character) ? character : escape;
}

function normalizeToken([token, unclosed]: RegExpExecArray): string {
	if (unclosed !== undefined) {
		return token;
	}
	if (token.startsWith('/*') || token.startsWith('//')) {
		return token.replace(/[^\r\n]/g, ' ');
	}
	return token.replace(ESCAPE, (escape, x, u, braced) => decodeEscape(escape, x, u, braced));
}

function escapeForRegExp(value: string): string {
	return value.replace(/[$]/g, '\\$&');
}

/**
 * There's no scope analysis here, so a name is only trusted when the file assigns it once. Minified code
 * reuses short names in every function, and following those would flag unrelated calls.
 */
function namesAssignedOnce(text: string): Set<string> {
	const counts = new Map<string, number>();
	for (const [, name] of text.matchAll(ASSIGNMENT)) {
		counts.set(name, (counts.get(name) ?? 0) + 1);
	}
	return new Set([...counts].filter(([, count]) => count === 1).map(([name]) => name));
}

function traceAliases(state: Mapped): Mapped {
	const aliases = new Map<string, string>();
	const assignedOnce = namesAssignedOnce(state.text);
	const addRenamedMembers = (list: string) => {
		for (const member of list.matchAll(RENAMED_MEMBER)) {
			aliases.set(member[2], member[1]);
		}
	};
	for (const match of state.text.matchAll(ALIAS_DECLARATION)) {
		if (assignedOnce.has(match[1])) {
			aliases.set(match[1], match[2]);
		}
	}
	for (const match of state.text.matchAll(DESTRUCTURE)) {
		addRenamedMembers(match[1]);
	}
	for (const match of state.text.matchAll(NAMED_IMPORT)) {
		addRenamedMembers(match[1]);
	}
	for (const [alias, target] of aliases) {
		if (alias === target) {
			aliases.delete(alias);
		}
	}
	if (aliases.size === 0) {
		return state;
	}
	const uses = new RegExp(`(?<![.\\w$])(?:${[...aliases.keys()].map(escapeForRegExp).join('|')})(?![\\w$])(?!\\s*=(?!=))`, 'g');
	return rewrite(state, uses, ([alias]) => aliases.get(alias) ?? alias);
}

/** Puts a string held in a local variable back at the call that would use it. */
function inlineSinkArguments(state: Mapped): Mapped {
	const values = new Map<string, string>();
	const assignedOnce = namesAssignedOnce(state.text);
	for (const match of state.text.matchAll(STRING_DECLARATION)) {
		if (assignedOnce.has(match[1]) && match[2].length <= 500) {
			values.set(match[1], match[2].trim());
		}
	}
	if (values.size === 0) {
		return state;
	}
	return rewrite(state, SINK_ARGUMENT, (match) => {
		if (match[2] !== undefined) {
			const value = values.get(match[2]);
			return value === undefined ? match[0] : `${match[1]}${value}`;
		}
		const value = values.get(match[4]);
		return value !== undefined && IDENTIFIER_STRING.test(value) ? `${match[3]}${value}` : match[0];
	});
}

function mergeConcatenation([match, expression]: RegExpExecArray): string {
	if (expression === undefined) {
		return match;
	}
	const merged = Array.from(expression.matchAll(CONCATENATED_PART), ([part]) => part.slice(1, -1)).join('');
	return merged.includes("'") ? `"${merged}"` : `'${merged}'`;
}

export function canonicalize(source: string): CanonicalText {
	let state: Mapped = { text: source };
	if (source.length <= MAX_CANONICAL_CHARS) {
		state = rewrite(state, TOKENS, normalizeToken);
		state = rewrite(state, WRAPPED_NAME, (match) => match[1]);
		state = traceAliases(state);
		state = inlineSinkArguments(state);
		state = rewrite(state, PLAIN_TEMPLATE, (match) => `'${match[1]}'`);
		state = rewrite(state, CONCATENATION, mergeConcatenation);
		state = rewrite(state, BRACKET_ACCESS, (match) => `.${match[1] ?? match[2]}`);
		state = rewrite(state, QUOTED_KEY, (match) => match[1] ?? match[2]);
	}
	const { text, positions } = state;
	return {
		text,
		changed: text !== source,
		toOriginal: (index) => positions ? positions[Math.min(index, positions.length - 1)] ?? index : index,
	};
}
