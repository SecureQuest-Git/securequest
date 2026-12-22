import { createHash } from 'node:crypto';
import * as vscode from 'vscode';
import { rules } from '../rules';
import { Tier } from '../licensing/license';
import { canonicalize, CanonicalText } from './canonicalize';
import { classifyFile, FileKind } from './fileKinds';
import { analyzeTaint, TaintView, tokenize } from './taint';

export interface AnalysisFinding {
	key: string;
	ruleId: string;
	xp: number;
	ignored: boolean;
	/** Identifies the flagged code across saves, so the same fix can only be rewarded once. */
	fingerprint: string;
	/** A literal that has to be gone from the file before this finding counts as fixed. */
	evidence?: string;
	diagnostic: vscode.Diagnostic;
}

// `#` covers configuration formats: YAML, TOML, INI, HCL and Dockerfiles. The rest are template comments:
// HTML <!-- -->, Handlebars {{! }}, EJS <%# %>, and Nunjucks and Twig {# #}. JavaScript block comments
// stay excluded on purpose (see the integrity tests), except as {/* */}, the only comment JSX allows between tags.
const IGNORE_COMMENT = String.raw`(?:(?:\/\/|#|<!--|\{\{!(?:--)?|<%#|\{#)\s*securequest-ignore\b|\{\/\*\s*securequest-ignore\b[^*]*\*\/\s*\})`;
const IGNORE_SAME_LINE = new RegExp(IGNORE_COMMENT);
const IGNORE_PREVIOUS_LINE = new RegExp(`^\\s*${IGNORE_COMMENT}`);
/**
 * A comment here usually means the code is deliberate, so it stops the warning, but it doesn't prove the
 * code is safe. It's treated like `securequest-ignore`: the finding stays present and adding the comment pays no XP.
 */
const QUIET_WHEN_COMMENTED = new Set(['swallowed-exception']);
/**
 * Code inside a comment doesn't run, so a finding that starts in one is quiet: a comment that only mentions
 * `eval()`, or a commented-out fix, is not a warning. Like an ignored finding it stays present, so
 * commenting risky code out still pays no XP. A secret is the exception: in a comment it's still leaked.
 */
const LOUD_IN_COMMENTS = new Set(['hardcoded-secret']);

/** Whether `offset` falls inside one of the sorted, non-overlapping `[start, end)` spans. */
function insideSpan(spans: ReadonlyArray<[number, number]>, offset: number): boolean {
	let low = 0;
	let high = spans.length - 1;
	while (low <= high) {
		const mid = (low + high) >> 1;
		if (offset < spans[mid][0]) {
			high = mid - 1;
		} else if (offset >= spans[mid][1]) {
			low = mid + 1;
		} else {
			return true;
		}
	}
	return false;
}

export function isIgnored(document: vscode.TextDocument, line: number): boolean {
	if (IGNORE_SAME_LINE.test(document.lineAt(line).text)) {
		return true;
	}
	return line > 0 && IGNORE_PREVIOUS_LINE.test(document.lineAt(line - 1).text);
}

export function fingerprintFinding(document: vscode.TextDocument, ruleId: string, line: number): string {
	const code = document.lineAt(line).text.replace(/\s+/g, '');
	return createHash('sha256').update(`${document.uri.toString()}\0${ruleId}\0${code}`).digest('hex').slice(0, 24);
}

/**
 * Runs a scan over the source and over rewritten forms of it, reporting their matches at the original
 * position. The original text comes first, so a finding the source already shows keeps its exact range, and
 * a rewritten form only adds findings that don't overlap one already found. `form` is the index of the
 * rewritten form a finding came from, and is left out for the source itself.
 */
export function scanForms<T extends { index?: number; length?: number }>(
	source: string,
	forms: readonly CanonicalText[],
	scan: (text: string) => T[]
): Array<T & { form?: number }> {
	const results: Array<T & { form?: number }> = scan(source);
	for (const [form, rewritten] of forms.entries()) {
		if (!rewritten.changed) {
			continue;
		}
		for (const finding of scan(rewritten.text)) {
			const start = rewritten.toOriginal(finding.index ?? 0);
			const end = rewritten.toOriginal((finding.index ?? 0) + Math.max((finding.length ?? 0) - 1, 0)) + 1;
			const overlaps = results.some((existing) => {
				const existingStart = existing.index ?? 0;
				return start < existingStart + (existing.length ?? 0) && existingStart < end;
			});
			if (!overlaps) {
				results.push({ ...finding, index: start, length: Math.max(end - start, 1), form });
			}
		}
	}
	results.sort((left, right) => (left.index ?? 0) - (right.index ?? 0));
	return results;
}

/** Runs a scan over the source and its canonical form. See {@link scanForms}. */
export function scanBothForms<T extends { index?: number; length?: number }>(
	source: string,
	canonical: CanonicalText,
	scan: (text: string) => T[]
): T[] {
	return scanForms(source, [canonical], scan);
}

const SOURCE_CODE_ONLY: readonly FileKind[] = ['code'];

/**
 * Documents whose kind is known without classifying them: a mission's untitled editor stands for a file, such
 * as a GitHub workflow, that its missing file name can't reveal. Keyed by document URI.
 */
const fileKindOverrides = new Map<string, FileKind>();

/** Sets the kind a document is scanned as, or clears it with `undefined`. */
export function setFileKindOverride(uri: vscode.Uri, kind: FileKind | undefined): void {
	if (kind) {
		fileKindOverrides.set(uri.toString(), kind);
	} else {
		fileKindOverrides.delete(uri.toString());
	}
}

export function hasFileKindOverride(document: vscode.TextDocument): boolean {
	return fileKindOverrides.has(document.uri.toString());
}

export function fileKindOf(document: vscode.TextDocument): FileKind {
	return fileKindOverrides.get(document.uri.toString()) ?? classifyFile(document.fileName, document.languageId, document.getText());
}

export function analyzeDocument(document: vscode.TextDocument, tier: Tier, kind: FileKind = fileKindOf(document)): AnalysisFinding[] {
	const source = document.getText();
	const activeRules = rules.filter((rule) => (rule.tier === 'free' || tier === 'paid') && (rule.fileKinds ?? SOURCE_CODE_ONLY).includes(kind));
	const results: AnalysisFinding[] = [];
	// Canonical rewriting undoes JavaScript workarounds, so it would only garble configuration formats.
	const canonical: CanonicalText = kind === 'code' ? canonicalize(source) : { text: source, changed: false, toOriginal: (index) => index };
	// Only source code reads request input; the pass returns quickly for files that never mention it.
	const taint = kind === 'code' && activeRules.some((rule) => rule.tracksRequestInput) ? analyzeTaint(source) : undefined;
	let comments: Array<[number, number]> | undefined;
	const inComment = (offset: number): boolean => {
		if (kind !== 'code') {
			return false;
		}
		if (!comments) {
			comments = [];
			tokenize(source, comments);
		}
		return insideSpan(comments, offset);
	};

	for (const rule of activeRules) {
		const taintView: TaintView | undefined = rule.tracksRequestInput ? taint?.viewFor(rule.id) : undefined;
		const findings = scanForms(source, taintView ? [canonical, taintView] : [canonical], (text) => rule.scan(text));
		for (const [occurrence, finding] of findings.entries()) {
			// A finding only the taint view shows says which variable carried the input there.
			const flow = taintView && finding.form === 1 ? taintView.flowIn(finding.index ?? 0, (finding.index ?? 0) + (finding.length ?? 0)) : undefined;
			const message = flow ? `${finding.message} Request input (${flow.rep}) reaches it through \`${flow.name}\`.` : finding.message;
			const range = finding.range ?? new vscode.Range(
				document.positionAt(finding.index ?? 0),
				document.positionAt((finding.index ?? 0) + (finding.length ?? 0))
			);
			// Only the comment-free copy matches this span, so a comment is what separates it from the raw pattern.
			const quietComment = (QUIET_WHEN_COMMENTED.has(rule.id) && rule.scan(document.getText(range)).length === 0)
				|| (!LOUD_IN_COMMENTS.has(rule.id) && inComment(document.offsetAt(range.start)));
			const diagnostic = new vscode.Diagnostic(
				range,
				message,
				vscode.DiagnosticSeverity.Warning
			);
			diagnostic.source = 'be';
			diagnostic.code = rule.id;
			results.push({
				key: `${rule.id}:${occurrence}`,
				ruleId: rule.id,
				xp: rule.xpReward,
				ignored: quietComment || isIgnored(document, range.start.line),
				fingerprint: fingerprintFinding(document, rule.id, range.start.line),
				evidence: finding.evidence,
				diagnostic,
			});
		}
	}

	return results;
}
