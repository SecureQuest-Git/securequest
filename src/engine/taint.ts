/**
 * Lightweight taint tracking for the request-input rules.
 *
 * The rules look for request input at a sink, such as `res.redirect(req.query.next)`. On their own they miss
 * the same input passed through a variable: `const next = req.query.next; res.redirect(next)`. This pass
 * follows request input through declarations, destructuring, assignments and string building inside one
 * file, then writes a copy of the source where each tainted variable at a use site reads as the input it
 * holds. The rules scan that copy like the canonical form, and findings map back to the original positions.
 *
 * What it does:
 * - Lexical scopes: a name declared in one handler doesn't leak into another, and parameters shadow it.
 * - Sanitizers: parseInt, Number and similar clear a value for every rule; escapers such as escapeHtml or
 *   escapeRegExp clear it only for the rule they protect against.
 * - Guards: a value checked with an allowlist such as `ALLOWED.has(next)` counts as safe afterwards.
 *
 * What it deliberately doesn't do: follow values into other functions or files, or tell branches apart. A
 * value passed through a function it doesn't know is treated as safe, so a mistake here costs a missed
 * finding rather than a false one. It works on tokens, not a parse tree, so template and component files
 * that aren't valid JavaScript still scan.
 */
import { CanonicalText } from './canonicalize';

const MAX_TAINT_CHARS = 500_000;
/**
 * Work limit for one pass, in loop steps: a fixed allowance plus a share per token. Real files measured at
 * no more than 4 steps per token. Crafted input such as `res.send(req.query.a=a=a=…` needs a number of
 * steps that grows with the square of its length, and without the limit a file near MAX_TAINT_CHARS would
 * block the extension host for half an hour. Over the limit the file gets no taint findings; the rules
 * still scan it as written.
 */
export const TAINT_BASE_STEPS = 200_000;
export const TAINT_STEPS_PER_TOKEN = 30;

class TaintBudgetExceeded extends Error {}
/** Files that never read request input skip the pass entirely. */
const MENTIONS_REQUEST_INPUT = /\b(?:req|request|ctx)\s*\??\.\s*(?:query|params|body|cookies|headers|request)\b/;

type TokenType = 'name' | 'punct' | 'string' | 'number' | 'regex' | 'templateOpen' | 'templateClose';

export interface Token {
	type: TokenType;
	value: string;
	start: number;
	end: number;
	newlineBefore: boolean;
}

const PUNCTUATOR = /(?:>>>=|\.\.\.|===|!==|\*\*=|<<=|>>=|>>>|&&=|\|\|=|\?\?=|=>|==|!=|<=|>=|&&|\|\||\?\?|\?\.(?!\d)|\+\+|--|\+=|-=|\*=|\/=|%=|&=|\|=|\^=|\*\*|<<|>>|[{}()[\];,<>+\-*/%&|^!~?:=.@#\\])/y;
const NAME = /[A-Za-z_$\u0080-￿][\w$\u0080-￿]*/y;
const NUMBER = /(?:0[xXbBoO][\da-fA-F_]+|(?:\d[\d_]*\.?[\d_]*|\.\d[\d_]*)(?:[eE][+-]?\d+)?)n?/y;
/** After these words a `/` starts a regular expression rather than a division. */
export const REGEX_AFTER_WORD = new Set(['return', 'typeof', 'case', 'do', 'else', 'in', 'of', 'new', 'delete', 'void', 'throw', 'instanceof', 'yield', 'await']);

function regexAllowed(previous: Token | undefined): boolean {
	if (!previous) {
		return true;
	}
	switch (previous.type) {
		case 'name':
			return REGEX_AFTER_WORD.has(previous.value);
		case 'punct':
			return ![')', ']', '}', '++', '--'].includes(previous.value);
		case 'templateOpen':
			return true;
		default:
			return false;
	}
}

/** The end of a regular expression literal starting at `start`, or -1 if the line ends first. */
export function regexEnd(text: string, start: number): number {
	let inClass = false;
	for (let position = start + 1; position < text.length; position += 1) {
		const char = text[position];
		if (char === '\n') {
			return -1;
		}
		if (char === '\\') {
			position += 1;
		} else if (char === '[') {
			inClass = true;
		} else if (char === ']') {
			inClass = false;
		} else if (char === '/' && !inClass) {
			let end = position + 1;
			while (/[a-z]/i.test(text[end] ?? '')) {
				end += 1;
			}
			return end;
		}
	}
	return -1;
}

/**
 * Splits JavaScript or TypeScript into tokens, skipping comments. Template literals become string pieces
 * around their `${ }` code, so the code inside is tokenized too. It never throws: text that isn't
 * JavaScript, such as the markup in a component file, just becomes tokens nothing matches.
 * Pass `comments` to collect the `[start, end)` span of every comment it skipped, in order.
 */
export function tokenize(text: string, comments?: Array<[number, number]>): Token[] {
	const tokens: Token[] = [];
	const braces: Array<'brace' | 'template'> = [];
	let index = 0;
	let newline = false;
	const push = (type: TokenType, start: number, end: number) => {
		tokens.push({ type, value: text.slice(start, end), start, end, newlineBefore: newline });
		newline = false;
	};
	/** Reads template text from `start` up to the closing backtick or the next `${`. */
	const readTemplate = (start: number): number => {
		for (let position = start; position < text.length; position += 1) {
			const char = text[position];
			if (char === '\\') {
				position += 1;
			} else if (char === '`') {
				push('string', start, position + 1);
				return position + 1;
			} else if (char === '$' && text[position + 1] === '{') {
				push('string', start, position);
				push('templateOpen', position, position + 2);
				braces.push('template');
				return position + 2;
			}
		}
		push('string', start, text.length);
		return text.length;
	};

	while (index < text.length) {
		const char = text[index];
		if (char === '\n') {
			newline = true;
			index += 1;
		} else if (/\s/.test(char)) {
			index += 1;
		} else if (char === '/' && text[index + 1] === '/') {
			const end = text.indexOf('\n', index);
			const stop = end < 0 ? text.length : end;
			comments?.push([index, stop]);
			index = stop;
		} else if (char === '/' && text[index + 1] === '*') {
			const end = text.indexOf('*/', index + 2);
			const stop = end < 0 ? text.length : end + 2;
			newline ||= text.slice(index, stop).includes('\n');
			comments?.push([index, stop]);
			index = stop;
		} else if (char === '\'' || char === '"') {
			let position = index + 1;
			while (position < text.length && text[position] !== char && text[position] !== '\n') {
				position += text[position] === '\\' ? 2 : 1;
			}
			const closed = text[position] === char;
			push('string', index, Math.min(closed ? position + 1 : position, text.length));
			index = closed ? position + 1 : position;
		} else if (char === '`') {
			index = readTemplate(index + 1);
		} else if (char === '}' && braces[braces.length - 1] === 'template') {
			braces.pop();
			push('templateClose', index, index + 1);
			index = readTemplate(index + 1);
		} else {
			const end = char === '/' && regexAllowed(tokens[tokens.length - 1]) ? regexEnd(text, index) : -1;
			if (end > 0) {
				push('regex', index, end);
				index = end;
				continue;
			}
			NAME.lastIndex = index;
			const name = NAME.exec(text);
			if (name) {
				push('name', index, index + name[0].length);
				index += name[0].length;
				continue;
			}
			NUMBER.lastIndex = index;
			const number = /[\d.]/.test(char) ? NUMBER.exec(text) : null;
			if (number && number[0] !== '.') {
				push('number', index, index + number[0].length);
				index += number[0].length;
				continue;
			}
			PUNCTUATOR.lastIndex = index;
			const value = PUNCTUATOR.exec(text)?.[0] ?? char;
			if (value === '{') {
				braces.push('brace');
			} else if (value === '}') {
				braces.pop();
			}
			push('punct', index, index + value.length);
			index += value.length;
		}
	}
	return tokens;
}

const isPunct = (token: Token | undefined, value: string) => token?.type === 'punct' && token.value === value;
const isOpener = (token: Token) => token.type === 'templateOpen' || (token.type === 'punct' && (token.value === '(' || token.value === '[' || token.value === '{'));
const isCloser = (token: Token) => token.type === 'templateClose' || (token.type === 'punct' && (token.value === ')' || token.value === ']' || token.value === '}'));
const CLOSER_FOR: Record<string, string> = { '(': ')', '[': ']', '{': '}', '${': '}' };

/** For each opening bracket, the index of its closing bracket, and the other way round. -1 when unmatched. */
function matchBrackets(tokens: Token[]): Int32Array {
	const pairs = new Int32Array(tokens.length).fill(-1);
	const stack: number[] = [];
	for (const [index, token] of tokens.entries()) {
		if (isOpener(token)) {
			stack.push(index);
		} else if (isCloser(token)) {
			// Skip openers that never closed, such as a stray bracket in markup.
			for (let depth = stack.length - 1; depth >= 0; depth -= 1) {
				const open = tokens[stack[depth]];
				const expected = open.type === 'templateOpen' ? 'templateClose' : 'punct';
				if (token.type === expected && CLOSER_FOR[open.value] === token.value) {
					pairs[stack[depth]] = index;
					pairs[index] = stack[depth];
					stack.length = depth;
					break;
				}
			}
		}
	}
	return pairs;
}

/** The rule IDs a value has been made safe for. */
type Cleared = ReadonlySet<string>;

interface Taint {
	/** How the value reads to the rules, such as `req.query.next`. */
	rep: string;
	cleared: Cleared;
}

export interface TaintFlow {
	/** The variable at the use site. */
	name: string;
	/** The request input it holds. */
	rep: string;
}

interface Use extends TaintFlow {
	start: number;
	end: number;
	replacement: string;
	cleared: Cleared;
}

export interface TaintView extends CanonicalText {
	/** The tainted variable the rewritten text put inside this range of the original, if any. */
	flowIn(start: number, end: number): TaintFlow | undefined;
}

export interface TaintAnalysis {
	/** The source with tainted variables written as their input, minus values made safe for this rule. */
	viewFor(ruleId: string): TaintView | undefined;
}

const NO_TAINT: TaintAnalysis = { viewFor: () => undefined };
/**
 * Following a value costs up to the length of the operand around it, so one expression follows at most this
 * many. Real code joins a handful of inputs at most; the first few already decide the result.
 */
const MAX_FOLLOWED_VALUES = 24;
const NOTHING_CLEARED: Cleared = new Set();
const SOURCE_FIELDS = new Set(['query', 'params', 'body', 'cookies', 'headers']);

/** Calls that return a number or boolean, so the result can't carry text into a sink. */
const NUMERIC_OR_BOOLEAN_METHODS = new Set(['includes', 'startsWith', 'endsWith', 'indexOf', 'lastIndexOf', 'test', 'has', 'some', 'every', 'findIndex', 'localeCompare', 'charCodeAt', 'codePointAt', 'isArray', 'hasOwnProperty']);
const NUMERIC_PROPERTIES = new Set(['length', 'size']);
/** Words that are never variables. */
const KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'with', 'return', 'typeof', 'await', 'new', 'in', 'of', 'instanceof', 'void', 'delete', 'throw', 'yield', 'case', 'do', 'else', 'function', 'class', 'const', 'let', 'var', 'import', 'export', 'from', 'as', 'async', 'this', 'super', 'true', 'false', 'null', 'undefined']);
const CONTROL_CALLS = new Set(['if', 'for', 'while', 'switch', 'with', 'return', 'typeof', 'await', 'void', 'delete', 'throw', 'yield', 'case', 'in', 'of', 'instanceof', 'else', 'do']);

/** Calls whose result is safe for every rule: numbers, booleans and IDs that reject anything else. */
const SANITIZE_ALL = new Set(['parseInt', 'parseFloat', 'Number', 'Boolean', 'isNaN', 'isFinite', 'BigInt', 'ObjectId', 'isValidObjectId']);
/** Escapers and filters, and the rules each one protects against. The value stays tainted for the rest. */
const PARTIAL_SANITIZERS = new Map<string, readonly string[]>(Object.entries({
	'RegExp.escape': ['regex-injection'],
	escapeRegExp: ['regex-injection'],
	escapeRegexp: ['regex-injection'],
	escapeRegex: ['regex-injection'],
	escapeStringRegexp: ['regex-injection'],
	'DOMPurify.sanitize': ['reflected-xss'],
	escapeHtml: ['reflected-xss'],
	escapeHTML: ['reflected-xss'],
	htmlEscape: ['reflected-xss'],
	encodeHTML: ['reflected-xss'],
	sanitizeHtml: ['reflected-xss'],
	filterXSS: ['reflected-xss'],
	xss: ['reflected-xss'],
	encode: ['reflected-xss'],
	// lodash, validator and he escape HTML; mysql and sqlstring escape SQL values.
	escape: ['reflected-xss', 'sql-injection'],
	encodeURIComponent: ['reflected-xss', 'path-traversal'],
	basename: ['path-traversal'],
	sanitizeFilename: ['path-traversal'],
	quote: ['command-injection'],
	shellEscape: ['command-injection'],
	shellescape: ['command-injection'],
	pick: ['mass-assignment'],
}));
/** Calls that pass their argument's text through, and any rules the conversion makes it safe for. */
const PASS_THROUGH = new Map<string, readonly string[]>(Object.entries({
	String: ['nosql-injection'],
	'JSON.stringify': ['nosql-injection'],
	'JSON.parse': [],
	decodeURIComponent: [],
	decodeURI: [],
	unescape: [],
	'Buffer.from': [],
	'Array.from': [],
	'Object.assign': [],
	'Object.keys': [],
	'Object.values': [],
	'Object.entries': [],
	'Promise.resolve': [],
	structuredClone: [],
	URL: [],
	'path.join': [],
	'path.resolve': [],
	'path.normalize': [],
	'path.posix.join': [],
	'path.posix.resolve': [],
	'url.resolve': [],
}));
/** Checks that count as validating a value when it's passed to them in an `if`. */
const VALIDATING_CHECK = /^(?:includes|has|test|matches|is[A-Z]\w*|isValid\w*|validate\w*)$/;

/** The member name read at `index` (`.name`, `?.name` or `['name']`), and the index after it. */
function memberAt(tokens: Token[], index: number): { name: string; end: number } | undefined {
	const token = tokens[index];
	if ((isPunct(token, '.') || isPunct(token, '?.')) && tokens[index + 1]?.type === 'name') {
		return { name: tokens[index + 1].value, end: index + 2 };
	}
	if (isPunct(token, '[') && tokens[index + 1]?.type === 'string' && isPunct(tokens[index + 2], ']')) {
		const name = tokens[index + 1].value.slice(1, -1);
		return /^[A-Za-z_$][\w$-]*$/.test(name) ? { name, end: index + 3 } : undefined;
	}
	return undefined;
}

function isMemberName(tokens: Token[], index: number): boolean {
	return isPunct(tokens[index - 1], '.') || isPunct(tokens[index - 1], '?.');
}

/** A key in an object literal, `{ key: value }`. A ternary's `?` or a `case` comes before its colon instead. */
function isObjectKey(tokens: Token[], index: number): boolean {
	return isPunct(tokens[index + 1], ':') && (isPunct(tokens[index - 1], '{') || isPunct(tokens[index - 1], ','));
}

/**
 * Request input at `index`: req or request with query, params, body, cookies or headers, and Koa's
 * ctx.query, ctx.params and ctx.request.*, with one optional field. It always reads as `req.<part>`.
 */
function sourceAt(tokens: Token[], index: number): { rep: string; end: number } | undefined {
	const root = tokens[index];
	if (root?.type !== 'name' || isMemberName(tokens, index)) {
		return undefined;
	}
	let part: { name: string; end: number } | undefined;
	if (root.value === 'req' || root.value === 'request') {
		part = memberAt(tokens, index + 1);
	} else if (root.value === 'ctx') {
		const first = memberAt(tokens, index + 1);
		part = first?.name === 'request' ? memberAt(tokens, first.end) : first && ['query', 'params'].includes(first.name) ? first : undefined;
	}
	if (!part || !SOURCE_FIELDS.has(part.name)) {
		return undefined;
	}
	const field = memberAt(tokens, part.end);
	return field && !isPunct(tokens[field.end], '(')
		? { rep: `req.${part.name}.${field.name}`, end: field.end }
		: { rep: `req.${part.name}`, end: part.end };
}

/** Whether the line break before `next` ends the statement, following JavaScript's semicolon insertion. */
function continuesExpression(previous: Token, next: Token): boolean {
	if (previous.type === 'punct' && ![')', ']', '}', '++', '--'].includes(previous.value)) {
		return true;
	}
	if (previous.type === 'templateOpen' || (previous.type === 'name' && ['typeof', 'new', 'await', 'void', 'delete', 'instanceof', 'in', 'of', 'yield'].includes(previous.value))) {
		return true;
	}
	if (next.type === 'punct') {
		return !['{', '(', '[', '!', '~', '++', '--', ';', '@', '#'].includes(next.value);
	}
	return next.type === 'name' && (next.value === 'instanceof' || next.value === 'in');
}

/** Delimiters that end a sub-expression: the operand around a value stops at one of these. */
const SEGMENT_DELIMITERS = new Set(['?', ':', ',', '&&', '||', '??', ';', '=', '=>', '+=', '-=', '??=', '||=', '&&=', '...']);
/** Operators whose result is a boolean or number. A value used with them doesn't reach the result as text. */
const NON_TEXT_OPERATORS = new Set(['===', '!==', '==', '!=', '<', '>', '<=', '>=', '!', '-', '*', '/', '%', '**', '~', '&', '|', '^', '<<', '>>', '>>>']);
const NON_TEXT_WORDS = new Set(['typeof', 'instanceof', 'in', 'void', 'delete']);

class Analyzer {
	private readonly pairs: Int32Array;
	/** For each token, the opening bracket it sits directly inside, or -1 at the top level. */
	private readonly parents: Int32Array;
	private readonly scopes: Array<Map<string, Taint | null>> = [new Map()];
	private readonly pendingScopes = new Map<number, string[]>();
	private readonly popAt = new Map<number, number>();
	/** Tokens that declare a name (bindings and parameters), so they aren't read as uses. */
	private readonly declarations = new Set<number>();
	/** Destructuring patterns, from their opening bracket to their closing one, which the main pass skips. */
	private readonly patterns = new Map<number, number>();
	readonly uses: Use[] = [];
	/** Loop steps taken so far. Past the budget the pass gives up, so a crafted file can't freeze the editor. */
	steps = 0;
	private readonly budget: number;

	constructor(private readonly tokens: Token[]) {
		this.budget = TAINT_BASE_STEPS + TAINT_STEPS_PER_TOKEN * tokens.length;
		this.pairs = matchBrackets(tokens);
		this.parents = new Int32Array(tokens.length).fill(-1);
		const open: number[] = [];
		for (let index = 0; index < tokens.length; index += 1) {
			this.spend();
			if (isCloser(tokens[index]) && this.pairs[index] >= 0) {
				open.length = Math.max(0, open.lastIndexOf(this.pairs[index]));
			}
			this.parents[index] = open.length > 0 ? open[open.length - 1] : -1;
			if (isOpener(tokens[index]) && this.pairs[index] > index) {
				open.push(index);
			}
		}
	}

	private spend(): void {
		this.steps += 1;
		if (this.steps > this.budget) {
			throw new TaintBudgetExceeded();
		}
	}

	run(): void {
		const { tokens } = this;
		for (let index = 0; index < tokens.length; index += 1) {
			this.spend();
			for (let pops = this.popAt.get(index) ?? 0; pops > 0; pops -= 1) {
				this.spend();
				this.popScope();
			}
			const patternEnd = this.patterns.get(index);
			if (patternEnd !== undefined) {
				index = patternEnd;
				continue;
			}
			const token = tokens[index];
			if (token.type === 'punct') {
				this.punctuation(index);
				continue;
			}
			if (token.type !== 'name' || isMemberName(tokens, index) || this.declarations.has(index)) {
				continue;
			}
			if (token.value === 'const' || token.value === 'let' || token.value === 'var') {
				this.declaration(index);
			} else if (token.value === 'function') {
				this.functionDeclaration(index);
			} else if (token.value === 'if' || token.value === 'while') {
				this.guard(index);
			} else if (!KEYWORDS.has(token.value)) {
				index = this.nameAt(index);
			}
		}
	}

	private punctuation(index: number): void {
		const token = this.tokens[index];
		if (token.value === '{') {
			this.scopes.push(new Map((this.pendingScopes.get(index) ?? []).map((name) => [name, null])));
		} else if (token.value === '}') {
			this.popScope();
		} else if (token.value === '(') {
			this.parameterList(index);
		} else if (token.value === '=>') {
			this.arrowBody(index);
		}
	}

	private popScope(): void {
		if (this.scopes.length > 1) {
			this.scopes.pop();
		}
	}

	private lookup(name: string): Taint | undefined {
		for (let depth = this.scopes.length - 1; depth >= 0; depth -= 1) {
			this.spend();
			if (this.scopes[depth].has(name)) {
				return this.scopes[depth].get(name) ?? undefined;
			}
		}
		return undefined;
	}

	private assign(name: string, taint: Taint | null): void {
		for (let depth = this.scopes.length - 1; depth >= 0; depth -= 1) {
			this.spend();
			if (this.scopes[depth].has(name)) {
				this.scopes[depth].set(name, taint);
				return;
			}
		}
		this.scopes[0].set(name, taint);
	}

	/** The end of the expression starting at `start`: a `;`, a closing bracket, or a line break that ends it. */
	private expressionEnd(start: number, stopAtComma: boolean): number {
		const { tokens } = this;
		for (let index = start; index < tokens.length; index += 1) {
			this.spend();
			const token = tokens[index];
			if (index > start && token.newlineBefore && !continuesExpression(tokens[index - 1], token)) {
				return index;
			}
			if (isOpener(token)) {
				const close = this.pairs[index];
				if (close < 0) {
					return index;
				}
				index = close;
			} else if (isCloser(token) || isPunct(token, ';') || (stopAtComma && isPunct(token, ','))) {
				return index;
			}
		}
		return tokens.length;
	}

	/** A name in a pattern or parameter list that the code declares, with the property it reads. */
	private bindingNames(open: number, close: number): Array<{ name: string; key?: string; index: number }> {
		const { tokens } = this;
		const names: Array<{ name: string; key?: string; index: number }> = [];
		const objectPattern = isPunct(tokens[open], '{');
		let depth = 0;
		let inDefault = false;
		for (let index = open; index <= close; index += 1) {
			this.spend();
			const token = tokens[index];
			if (isOpener(token)) {
				depth += 1;
			} else if (isCloser(token)) {
				depth -= 1;
			} else if (isPunct(token, '=')) {
				inDefault = true;
			} else if (isPunct(token, ',')) {
				inDefault = false;
			} else if (!inDefault && token.type === 'name' && !isMemberName(tokens, index) && !isPunct(tokens[index + 1], ':') && !KEYWORDS.has(token.value)) {
				const previous = tokens[index - 1];
				let key: string | undefined;
				if (objectPattern && depth === 1 && !isPunct(previous, '...')) {
					const keyToken = isPunct(previous, ':') ? tokens[index - 2] : token;
					const keyName = keyToken.type === 'string' ? keyToken.value.slice(1, -1) : keyToken.value;
					key = /^[A-Za-z_$][\w$-]*$/.test(keyName) ? keyName : undefined;
				}
				names.push({ name: token.value, key, index });
			}
		}
		return names;
	}

	private declaration(keyword: number): void {
		const { tokens } = this;
		let index = keyword + 1;
		while (index < tokens.length) {
			this.spend();
			const target = tokens[index];
			let names: Array<{ name: string; key?: string }>;
			let after: number;
			if (target.type === 'name') {
				names = [{ name: target.value }];
				this.declarations.add(index);
				after = index + 1;
			} else if ((isPunct(target, '{') || isPunct(target, '[')) && this.pairs[index] > index) {
				const close = this.pairs[index];
				const bound = this.bindingNames(index, close);
				names = bound;
				for (const name of bound) {
					this.spend();
					this.declarations.add(name.index);
				}
				this.patterns.set(index, close);
				after = close + 1;
			} else {
				return;
			}
			// A TypeScript annotation, `const name: Type = value`.
			if (isPunct(tokens[after], ':')) {
				while (after < tokens.length && !isPunct(tokens[after], '=') && !isPunct(tokens[after], ';') && !isPunct(tokens[after], ',') && !tokens[after + 1]?.newlineBefore) {
					this.spend();
					after += 1;
				}
			}
			const operator = tokens[after];
			let taint: Taint | undefined;
			let end = after;
			if (isPunct(operator, '=')) {
				end = this.expressionEnd(after + 1, true);
				taint = this.evaluate(after + 1, end);
			} else if (operator?.type === 'name' && (operator.value === 'of' || operator.value === 'in')) {
				// for (const item of req.body.items): each item, or each key, is request input too.
				end = this.expressionEnd(after + 1, true);
				taint = this.evaluate(after + 1, end);
			}
			const scope = this.scopes[this.scopes.length - 1];
			for (const { name, key } of names) {
				this.spend();
				scope.set(name, taint ? { rep: key ? `${taint.rep}.${key}` : taint.rep, cleared: taint.cleared } : null);
			}
			if (!isPunct(tokens[end], ',')) {
				return;
			}
			index = end + 1;
		}
	}

	private functionDeclaration(keyword: number): void {
		let index = keyword + 1;
		if (isPunct(this.tokens[index], '*')) {
			index += 1;
		}
		if (this.tokens[index]?.type === 'name') {
			this.declarations.add(index);
			index += 1;
		}
		if (isPunct(this.tokens[index], '(')) {
			this.parameters(index, true);
		}
	}

	/** Marks a parameter list's names as declared and shadows them in the function body. */
	private parameters(open: number, alwaysFunction = false): boolean {
		const close = this.pairs[open];
		if (close < 0) {
			return false;
		}
		const body = this.bodyAfter(close);
		const arrow = this.arrowAfter(close);
		if (!alwaysFunction && arrow < 0 && body < 0) {
			return false;
		}
		const names = this.bindingNames(open, close);
		for (const name of names) {
			this.spend();
			this.declarations.add(name.index);
		}
		const list = names.map((name) => name.name);
		if (body >= 0) {
			this.pendingScopes.set(body, list);
		} else if (arrow >= 0) {
			this.arrowParameters.set(arrow, list);
		}
		return true;
	}

	private readonly arrowParameters = new Map<number, string[]>();

	/**
	 * A `(` that starts a parameter list: an arrow function, a method, or a catch clause. Calls such as
	 * `if (...) {` and `foo(...)` without a body after them are left alone.
	 */
	private parameterList(open: number): void {
		const previous = this.tokens[open - 1];
		if (previous?.type === 'name' && CONTROL_CALLS.has(previous.value)) {
			return;
		}
		const close = this.pairs[open];
		if (close < 0) {
			return;
		}
		if (this.arrowAfter(close) >= 0 || (previous?.type === 'name' && this.bodyAfter(close) >= 0)) {
			this.parameters(open);
		}
	}

	/** The `=>` after a parameter list, allowing a TypeScript return type. */
	private arrowAfter(close: number): number {
		const { tokens } = this;
		if (isPunct(tokens[close + 1], '=>')) {
			return close + 1;
		}
		if (!isPunct(tokens[close + 1], ':')) {
			return -1;
		}
		for (let index = close + 2; index < Math.min(tokens.length, close + 20); index += 1) {
			this.spend();
			if (isPunct(tokens[index], '=>')) {
				return index;
			}
			if (isPunct(tokens[index], ';') || isPunct(tokens[index], '{') || isPunct(tokens[index], '}')) {
				return -1;
			}
		}
		return -1;
	}

	/** The `{` of a function body after a parameter list, allowing a TypeScript return type. */
	private bodyAfter(close: number): number {
		const { tokens } = this;
		if (isPunct(tokens[close + 1], '{')) {
			return close + 1;
		}
		if (!isPunct(tokens[close + 1], ':')) {
			return -1;
		}
		for (let index = close + 2; index < Math.min(tokens.length, close + 20); index += 1) {
			this.spend();
			if (isPunct(tokens[index], '{') && !isPunct(tokens[index - 1], ':')) {
				return index;
			}
			if (isPunct(tokens[index], ';') || isPunct(tokens[index], '=>') || isPunct(tokens[index], ')')) {
				return -1;
			}
		}
		return -1;
	}

	private arrowBody(arrow: number): void {
		const { tokens } = this;
		let names = this.arrowParameters.get(arrow);
		if (!names && tokens[arrow - 1]?.type === 'name') {
			// A single parameter without brackets, `item => ...`.
			this.declarations.add(arrow - 1);
			names = [tokens[arrow - 1].value];
		}
		if (!names) {
			return;
		}
		if (isPunct(tokens[arrow + 1], '{')) {
			this.pendingScopes.set(arrow + 1, names);
			return;
		}
		// An expression body: the parameters are in scope until it ends.
		this.scopes.push(new Map(names.map((name) => [name, null])));
		const end = this.expressionEnd(arrow + 1, true);
		this.popAt.set(end, (this.popAt.get(end) ?? 0) + 1);
	}

	/**
	 * `if (ALLOWED.has(next))` and `if (!isValidUrl(next))` validate the value, so later uses are safe.
	 * `typeof value === 'string'` rules out the objects NoSQL injection needs.
	 */
	private guard(keyword: number): void {
		const { tokens } = this;
		const open = keyword + 1;
		const close = this.pairs[open];
		if (!isPunct(tokens[open], '(') || close < 0) {
			return;
		}
		for (let index = open + 1; index < close; index += 1) {
			this.spend();
			const token = tokens[index];
			if (token.type !== 'name' || isMemberName(tokens, index)) {
				continue;
			}
			const taint = this.lookup(token.value);
			if (!taint) {
				continue;
			}
			const callee = this.enclosingCallee(index, open);
			if (callee && VALIDATING_CHECK.test(callee.last)) {
				this.assign(token.value, null);
			} else if (tokens[index - 1]?.value === 'typeof') {
				const checksNumber = tokens.slice(index + 1, index + 4).some((next) => /^['"]number['"]$/.test(next.value));
				this.assign(token.value, checksNumber ? null : { rep: taint.rep, cleared: new Set([...taint.cleared, 'nosql-injection']) });
			}
		}
	}

	/** The function called with the argument at `index`, looking no further out than `limit`. */
	private enclosingCallee(index: number, limit: number): { full: string; last: string } | undefined {
		for (let position = index - 1; position > limit; position -= 1) {
			this.spend();
			const token = this.tokens[position];
			if (isCloser(token) && this.pairs[position] >= 0) {
				position = this.pairs[position];
			} else if (isPunct(token, '(')) {
				return this.calleeBefore(position);
			}
		}
		return undefined;
	}

	/** The function name before a `(`, such as `path.join`, or undefined for a grouping bracket. */
	private calleeBefore(open: number): { full: string; last: string } | undefined {
		const { tokens } = this;
		const previous = tokens[open - 1];
		if (!previous) {
			return undefined;
		}
		if (isPunct(previous, ')') || isPunct(previous, ']')) {
			return { full: '?', last: '?' };
		}
		if (previous.type !== 'name' || CONTROL_CALLS.has(previous.value)) {
			return undefined;
		}
		const parts = [previous.value];
		for (let index = open - 2; index >= 1 && (isPunct(tokens[index], '.') || isPunct(tokens[index], '?.')) && tokens[index - 1].type === 'name'; index -= 2) {
			this.spend();
			parts.unshift(tokens[index - 1].value);
		}
		return { full: parts.join('.'), last: previous.value };
	}

	/** A name outside a declaration: an assignment to it, or a use the rewritten text should replace. */
	private nameAt(index: number): number {
		const { tokens } = this;
		const token = tokens[index];
		const next = tokens[index + 1];
		if (next?.type === 'punct' && ['=', '+=', '??=', '||='].includes(next.value)) {
			const end = this.expressionEnd(index + 2, true);
			const taint = this.evaluate(index + 2, end);
			if (next.value === '=') {
				this.assign(token.value, taint ?? null);
			} else if (taint) {
				this.assign(token.value, taint);
			}
			return index;
		}
		const source = sourceAt(tokens, index);
		if (source) {
			// request.body and ctx.query read as req.body and req.query, the spelling the rules look for.
			if (token.value !== 'req') {
				const last = tokens[source.end - 1];
				this.uses.push({ start: token.start, end: last.end, replacement: source.rep, name: tokens.slice(index, source.end).map((part) => part.value).join(''), rep: source.rep, cleared: NOTHING_CLEARED });
			}
			return source.end - 1;
		}
		const taint = this.lookup(token.value);
		if (!taint || isObjectKey(tokens, index) || isPunct(next, '=>') || isPunct(next, '(')) {
			return index;
		}
		const shorthand = (isPunct(tokens[index - 1], '{') || isPunct(tokens[index - 1], ',')) && (isPunct(next, ',') || isPunct(next, '}')) && this.inObjectLiteral(index);
		this.uses.push({
			start: token.start,
			end: token.end,
			replacement: shorthand ? `${token.value}: ${taint.rep}` : taint.rep,
			name: token.value,
			rep: taint.rep,
			cleared: taint.cleared,
		});
		return index;
	}

	/** Whether the innermost bracket around `index` is an object literal's `{`. */
	private inObjectLiteral(index: number): boolean {
		const open = this.parents[index];
		if (open < 0 || !isPunct(this.tokens[open], '{')) {
			return false;
		}
		const before = this.tokens[open - 1];
		return !!before && (before.type === 'punct' ? !['=>', ')', ';', '}', '{'].includes(before.value) : before.value === 'return');
	}

	/**
	 * Whether the expression from `start` to `end` carries request input, and how it reads. Every tainted
	 * value in it is followed outwards: through method calls, operators, and the calls it's passed to.
	 */
	private evaluate(start: number, end: number): Taint | undefined {
		const { tokens } = this;
		const stack: number[] = [];
		const found: Taint[] = [];
		let followedCount = 0;
		for (let index = start; index < end && followedCount < MAX_FOLLOWED_VALUES; index += 1) {
			this.spend();
			const token = tokens[index];
			if (isOpener(token)) {
				// A function body inside the expression runs later, if at all. Its values don't flow out.
				const before = tokens[index - 1];
				if (isPunct(token, '{') && (isPunct(before, '=>') || isPunct(before, ')')) && this.pairs[index] > index) {
					index = this.pairs[index];
					continue;
				}
				stack.push(index);
				continue;
			}
			if (isCloser(token)) {
				stack.pop();
				continue;
			}
			if (token.type !== 'name' || isMemberName(tokens, index)) {
				continue;
			}
			const source = sourceAt(tokens, index);
			let atom: { rep: string; end: number; cleared: Cleared } | undefined;
			if (source) {
				atom = { rep: source.rep, end: source.end, cleared: NOTHING_CLEARED };
			} else if (!isObjectKey(tokens, index) && !KEYWORDS.has(token.value)) {
				const taint = this.lookup(token.value);
				atom = taint && { rep: taint.rep, end: index + 1, cleared: taint.cleared };
			}
			if (!atom) {
				continue;
			}
			followedCount += 1;
			const followed = this.follow(index, atom, stack, start, end);
			if (followed) {
				found.push(followed);
			}
			index = atom.end - 1;
		}
		if (found.length === 0) {
			return undefined;
		}
		// The result is only safe for a rule if every tainted part of it is.
		const cleared = [...found[0].cleared].filter((rule) => found.every((taint) => taint.cleared.has(rule)));
		return { rep: found[0].rep, cleared: new Set(cleared) };
	}

	/** Member reads and method calls after a value. Returns where they end, or undefined if the result is a number or boolean. */
	private afterValue(position: number, end: number, cleared: Set<string>): number | undefined {
		const { tokens } = this;
		while (position < end) {
			this.spend();
			const member = memberAt(tokens, position);
			if (!member) {
				break;
			}
			if (isPunct(tokens[member.end], '(') && this.pairs[member.end] > member.end) {
				if (NUMERIC_OR_BOOLEAN_METHODS.has(member.name)) {
					return undefined;
				}
				if (member.name === 'replace' || member.name === 'replaceAll') {
					cleared.add('regex-injection');
				}
				position = this.pairs[member.end] + 1;
				continue;
			}
			if (NUMERIC_PROPERTIES.has(member.name)) {
				return undefined;
			}
			position = member.end;
		}
		return position;
	}

	private follow(index: number, atom: { rep: string; end: number; cleared: Cleared }, stack: number[], start: number, end: number): Taint | undefined {
		const { tokens } = this;
		const cleared = new Set(atom.cleared);
		let valueEnd = this.afterValue(atom.end, end, cleared);
		if (valueEnd === undefined) {
			return undefined;
		}
		let valueStart = index;
		// Walk out one bracket at a time, checking the operators at each level.
		for (let level = stack.length; level >= 0; level -= 1) {
			this.spend();
			const open = level > 0 ? stack[level - 1] : start - 1;
			const close = level > 0 ? this.pairs[open] : end;
			const segment = this.segment(valueStart, valueEnd, open + 1, close);
			if (!segment) {
				return undefined;
			}
			const { before, after } = segment;
			if (isPunct(tokens[before], '=>') || isPunct(tokens[after], '?')) {
				// The body of an arrow function, or the condition of a ternary.
				return undefined;
			}
			if (isPunct(tokens[before], '?') || isPunct(tokens[before], ':')) {
				const condition = this.ternaryCondition(before, open + 1);
				if (condition) {
					const verdict = this.conditionVerdict(condition[0], condition[1]);
					if (verdict === 'safe') {
						return undefined;
					}
					if (verdict === 'string') {
						cleared.add('nosql-injection');
					}
				}
			}
			if (level === 0) {
				break;
			}
			const opener = tokens[open];
			if (opener.type === 'templateOpen') {
				cleared.add('nosql-injection');
			} else if (isPunct(opener, '[')) {
				const before = tokens[open - 1];
				// users[req.params.id] reads a stored value; [a, b] is an array holding the input.
				if (before && (before.type === 'name' || isPunct(before, ')') || isPunct(before, ']')) && !KEYWORDS.has(before.value)) {
					return undefined;
				}
			} else if (isPunct(opener, '(')) {
				if (this.arrowAfter(close) >= 0) {
					return undefined;
				}
				const callee = this.calleeBefore(open);
				if (callee) {
					const effect = this.callEffect(callee);
					if (!effect) {
						return undefined;
					}
					for (const rule of effect) {
						this.spend();
						cleared.add(rule);
					}
					valueStart = open - (callee.full === '?' ? 1 : callee.full.split('.').length * 2 - 1);
				} else {
					valueStart = open;
				}
				const afterCall = this.afterValue(close + 1, end, cleared);
				if (afterCall === undefined) {
					return undefined;
				}
				valueEnd = afterCall;
				continue;
			}
			valueStart = open;
			valueEnd = close + 1;
		}
		return { rep: atom.rep, cleared };
	}

	/**
	 * The operand around a value at one bracket level: the delimiters on each side, after checking that no
	 * operator in it turns the value into a number or boolean. Undefined when one does.
	 */
	private segment(valueStart: number, valueEnd: number, from: number, to: number): { before: number; after: number } | undefined {
		const { tokens } = this;
		const nonText = (token: Token) => (token.type === 'punct' && NON_TEXT_OPERATORS.has(token.value)) || (token.type === 'name' && NON_TEXT_WORDS.has(token.value));
		let before = from - 1;
		for (let index = valueStart - 1; index >= from; index -= 1) {
			this.spend();
			const token = tokens[index];
			if (isCloser(token) && this.pairs[index] >= from) {
				index = this.pairs[index];
				continue;
			}
			if ((token.type === 'punct' && SEGMENT_DELIMITERS.has(token.value)) || (token.type === 'name' && token.value === 'return')) {
				before = index;
				break;
			}
			if (nonText(token)) {
				return undefined;
			}
		}
		let after = to;
		for (let index = valueEnd; index < to; index += 1) {
			this.spend();
			const token = tokens[index];
			if (isOpener(token) && this.pairs[index] > index) {
				index = this.pairs[index];
				continue;
			}
			if (token.type === 'punct' && SEGMENT_DELIMITERS.has(token.value)) {
				after = index;
				break;
			}
			if (nonText(token)) {
				return undefined;
			}
		}
		return { before, after };
	}

	/** The condition of the ternary whose `?` or `:` is at `delimiter`. */
	private ternaryCondition(delimiter: number, from: number): [number, number] | undefined {
		const { tokens } = this;
		let question = delimiter;
		if (isPunct(tokens[delimiter], ':')) {
			let depth = 0;
			question = -1;
			for (let index = delimiter - 1; index >= from; index -= 1) {
				this.spend();
				const token = tokens[index];
				if (isCloser(token) && this.pairs[index] >= from) {
					index = this.pairs[index];
				} else if (isPunct(token, ':')) {
					depth += 1;
				} else if (isPunct(token, '?')) {
					if (depth === 0) {
						question = index;
						break;
					}
					depth -= 1;
				}
			}
			if (question < 0) {
				return undefined;
			}
		}
		let conditionStart = from;
		for (let index = question - 1; index >= from; index -= 1) {
			this.spend();
			const token = tokens[index];
			if (isCloser(token) && this.pairs[index] >= from) {
				index = this.pairs[index];
			} else if (token.type === 'punct' && [',', ';', '=', '=>', '?', ':', '...'].includes(token.value)) {
				conditionStart = index + 1;
				break;
			}
		}
		return [conditionStart, question];
	}

	/** What a ternary's condition proves about its branches: an allowlist check, or a string type check. */
	private conditionVerdict(start: number, end: number): 'safe' | 'string' | undefined {
		const { tokens } = this;
		let verdict: 'string' | undefined;
		for (let index = start; index < end; index += 1) {
			this.spend();
			const token = tokens[index];
			if (isPunct(token, '(')) {
				const callee = this.calleeBefore(index);
				if (callee && VALIDATING_CHECK.test(callee.last)) {
					return 'safe';
				}
			} else if (token.type === 'name' && token.value === 'typeof') {
				const checked = tokens.slice(index + 1, Math.min(end + 1, index + 12)).find((next) => next.type === 'string');
				if (checked && /^['"]number['"]$/.test(checked.value)) {
					return 'safe';
				}
				verdict = 'string';
			}
		}
		return verdict;
	}

	/** The rules a call clears, or undefined for a call whose result isn't assumed to carry its argument. */
	private callEffect(callee: { full: string; last: string }): readonly string[] | undefined {
		if (SANITIZE_ALL.has(callee.last) || callee.full.startsWith('Math.')) {
			return undefined;
		}
		return PARTIAL_SANITIZERS.get(callee.full) ?? PASS_THROUGH.get(callee.full) ?? PARTIAL_SANITIZERS.get(callee.last);
	}
}

/** Builds the rewritten text and the map from each of its characters back to the source. */
function rewriteUses(source: string, uses: Use[]): TaintView {
	const pieces: string[] = [];
	const positions: number[] = [];
	let cursor = 0;
	for (const use of uses) {
		pieces.push(source.slice(cursor, use.start));
		for (let index = cursor; index < use.start; index += 1) {
			positions.push(index);
		}
		pieces.push(use.replacement);
		// The first character maps to the variable's start and the rest to its end, so a match that begins or
		// ends anywhere inside the replacement still covers the whole variable in the original.
		for (let index = 0; index < use.replacement.length; index += 1) {
			positions.push(index === 0 ? use.start : use.end - 1);
		}
		cursor = use.end;
	}
	pieces.push(source.slice(cursor));
	for (let index = cursor; index < source.length; index += 1) {
		positions.push(index);
	}
	const map = Int32Array.from(positions);
	return {
		text: pieces.join(''),
		changed: uses.length > 0,
		toOriginal: (index) => map[Math.min(index, map.length - 1)] ?? index,
		flowIn: (start, end) => uses.find((use) => use.start < end && use.end > start),
	};
}

/** Runs the pass over a file and reports the work it took. Counting steps, unlike timing, gives the same result every run. */
export function traceRequestInput(source: string) {
	const tokens = tokenize(source);
	const analyzer = new Analyzer(tokens);
	let gaveUp = false;
	try {
		analyzer.run();
	} catch (error) {
		if (!(error instanceof TaintBudgetExceeded)) {
			throw error;
		}
		gaveUp = true;
	}
	return { uses: gaveUp ? [] : analyzer.uses, steps: analyzer.steps, tokenCount: tokens.length, gaveUp };
}

export function analyzeTaint(source: string): TaintAnalysis {
	if (source.length > MAX_TAINT_CHARS || !MENTIONS_REQUEST_INPUT.test(source)) {
		return NO_TAINT;
	}
	const uses = traceRequestInput(source).uses.sort((left, right) => left.start - right.start);
	if (uses.length === 0) {
		return NO_TAINT;
	}
	const views = new Map<string, TaintView | undefined>();
	return {
		viewFor(ruleId) {
			const included = uses.filter((use) => !use.cleared.has(ruleId));
			const key = included.map((use) => use.start).join(',');
			if (!views.has(key)) {
				views.set(key, included.length > 0 ? rewriteUses(source, included) : undefined);
			}
			return views.get(key);
		},
	};
}
