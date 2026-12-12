import { regexEnd, REGEX_AFTER_WORD } from './taint';

/** One open construct. `value` says whether the code just read is an operand, after which `<` and `/` are operators. */
type Frame = { kind: 'code' | 'template' | 'tag' | 'children'; value: boolean };

const WORD = /[A-Za-z_$\u0080-\uffff][\w$\u0080-\uffff]*/y;
const TAG_START = /<(?:>|[A-Za-z_$][\w$.:-]*)/y;
const CLOSING_TAG = /<\/[^>]*>/y;
/** Generic functions and function types, which .tsx files can also contain: `<T,>(x) => x`, `<T extends U>(x) => x`, `<T>(x: T) => void`. */
const GENERIC_FUNCTION = /<\s*[\w$]+\s*(?:,|\bextends\s+[^=>]|>\s*\([^)]*\)\s*=>)/y;

function matchAt(pattern: RegExp, text: string, index: number): string | undefined {
	pattern.lastIndex = index;
	return pattern.exec(text)?.[0];
}

function endOf(text: string, terminator: string, from: number): number {
	const found = text.indexOf(terminator, from);
	return found < 0 ? text.length : found + terminator.length;
}

function quotedEnd(text: string, start: number, escapes: boolean): number {
	for (let index = start + 1; index < text.length; index += 1) {
		if (text[index] === text[start]) {
			return index + 1;
		}
		if (escapes && text[index] === '\\') {
			index += 1;
		} else if (escapes && text[index] === '\n') {
			return index;
		}
	}
	return text.length;
}

function commentEnd(text: string, index: number): number | undefined {
	if (text.startsWith('//', index)) {
		const newline = text.indexOf('\n', index);
		return newline < 0 ? text.length : newline;
	}
	return text.startsWith('/*', index) ? endOf(text, '*/', index + 2) : undefined;
}

function openTag(text: string, index: number, frames: Frame[]): number | undefined {
	const tag = matchAt(TAG_START, text, index);
	if (tag) {
		frames.push({ kind: tag === '<>' ? 'children' : 'tag', value: false });
	}
	return tag ? index + tag.length : undefined;
}

function closeElement(frames: Frame[]): void {
	frames.pop();
	frames[frames.length - 1].value = true;
}

function readTemplate(text: string, index: number, frames: Frame[]): number {
	if (text[index] === '\\') {
		return index + 2;
	}
	if (text[index] === '`') {
		closeElement(frames);
	} else if (text.startsWith('${', index)) {
		frames.push({ kind: 'code', value: false });
		return index + 2;
	}
	return index + 1;
}

function readChildren(text: string, index: number, frames: Frame[]): number {
	if (text[index] === '{') {
		frames.push({ kind: 'code', value: false });
		return index + 1;
	}
	const closing = matchAt(CLOSING_TAG, text, index);
	if (closing) {
		closeElement(frames);
		return index + closing.length;
	}
	return openTag(text, index, frames) ?? index + 1;
}

function readTag(text: string, index: number, frames: Frame[]): number {
	const char = text[index];
	if (char === '"' || char === '\'') {
		return quotedEnd(text, index, false);
	}
	if (char === '{') {
		frames.push({ kind: 'code', value: false });
	} else if (text.startsWith('/>', index)) {
		closeElement(frames);
		return index + 2;
	} else if (char === '>') {
		frames[frames.length - 1].kind = 'children';
	}
	return commentEnd(text, index) ?? index + 1;
}

function readCode(text: string, index: number, frames: Frame[]): number {
	const frame = frames[frames.length - 1];
	const char = text[index];
	const comment = commentEnd(text, index);
	if (comment !== undefined || /\s/.test(char)) {
		return comment ?? index + 1;
	}
	const word = matchAt(WORD, text, index);
	if (word) {
		frame.value = text[index - 1] === '.' || !REGEX_AFTER_WORD.has(word) && word !== 'default';
		return index + word.length;
	}
	if (char === '<' && !frame.value && !matchAt(GENERIC_FUNCTION, text, index)) {
		const opened = openTag(text, index, frames);
		if (opened !== undefined) {
			return opened;
		}
	}
	const regex = char === '/' && !frame.value ? regexEnd(text, index) : -1;
	if (char === '"' || char === '\'' || regex > 0) {
		frame.value = true;
		return regex > 0 ? regex : quotedEnd(text, index, true);
	}
	if (char === '`' || char === '{') {
		frames.push({ kind: char === '`' ? 'template' : 'code', value: false });
	} else if (char === '}' && frames.length > 1) {
		closeElement(frames);
	} else {
		frame.value = /[\d)\]}]/.test(char);
	}
	return index + 1;
}

const READERS = { code: readCode, template: readTemplate, tag: readTag, children: readChildren };

/**
 * Whether text inserted at `offset` would sit between JSX tags, where `//` isn't a comment but text shown on
 * the page. This is a light scanner rather than a parser, so code it misreads gets the answer for plain code.
 */
export function isInJsxChildren(text: string, offset: number): boolean {
	const frames: Frame[] = [{ kind: 'code', value: false }];
	let index = 0;
	while (index < offset) {
		index = READERS[frames[frames.length - 1].kind](text, index, frames);
	}
	return index === offset && frames[frames.length - 1].kind === 'children';
}
