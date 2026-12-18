import * as vscode from 'vscode';
import type { App } from '../app';
import { FindingTarget, hasPro } from '../edition';
import { fileKindOf } from '../engine/analyzer';
import { CONFIG_KINDS } from '../engine/fileKinds';
import { isInJsxChildren } from '../engine/jsxContext';
import { practiceAction } from '../gamification/practice';
import { quickFixes } from './quickFixes';

const SCRIPT_LANGUAGES = new Set(['javascript', 'javascriptreact', 'typescript', 'typescriptreact']);
const MARKUP_LANGUAGES = new Set(['html', 'xml']);

/**
 * The comment that silences a finding on the next line, in the file's own syntax, or undefined when the file
 * has no comment syntax the scanner reads (JSON) or the right one is unclear (a Vue file mixes several).
 */
function ignoreComment(document: vscode.TextDocument, lineStart: vscode.Position): string | undefined {
	const kind = fileKindOf(document);
	if (CONFIG_KINDS.includes(kind)) {
		return ['json', 'jsonc', 'json5'].includes(document.languageId) || /\.json5?c?$/i.test(document.fileName) ? undefined : '# securequest-ignore';
	}
	if (kind !== 'code') {
		return undefined;
	}
	if (MARKUP_LANGUAGES.has(document.languageId)) {
		return '<!-- securequest-ignore -->';
	}
	if (!SCRIPT_LANGUAGES.has(document.languageId)) {
		return undefined;
	}
	// A .ts file can't hold JSX, and its `<Type>value` casts look like tags.
	const inJsx = document.languageId !== 'typescript' && isInJsxChildren(document.getText(), document.offsetAt(lineStart));
	return inJsx ? '{/* securequest-ignore */}' : '// securequest-ignore';
}

/** The lightbulb menu on a finding: AI help, a one-click fix, practice, and ignore. */
export function registerCodeActions({ licenseStore, stateStore }: App, isMissionDocument: (document: vscode.TextDocument) => boolean): vscode.Disposable {
	const codeActionProvider: vscode.CodeActionProvider = {
		provideCodeActions(document, _range, codeActionContext) {
			return codeActionContext.diagnostics.flatMap((diagnostic) => {
				if (diagnostic.source !== 'be') {
					return [];
				}
				const ruleId = typeof diagnostic.code === 'string'
					? diagnostic.code
					: typeof diagnostic.code === 'object'
						? String(diagnostic.code.value)
						: undefined;
				if (!ruleId) {
					return [];
				}
				const actions: vscode.CodeAction[] = [];
				// The AI commands come with the Pro module, so a build without it doesn't offer them.
				if (hasPro) {
					const proPrefix = licenseStore.isPaid() ? '' : 'SecureQuest Pro: ';
					const target: FindingTarget = { ruleId, uri: document.uri, range: diagnostic.range, message: diagnostic.message };
					const explanation = new vscode.CodeAction(`${proPrefix}Explain with AI`, vscode.CodeActionKind.QuickFix);
					explanation.diagnostics = [diagnostic];
					explanation.command = { title: 'Explain with AI', command: 'be.explainFinding', arguments: [target] };
					actions.push(explanation);
					const aiRewrite = new vscode.CodeAction(`${proPrefix}Suggest secure rewrite with AI`, vscode.CodeActionKind.QuickFix);
					aiRewrite.diagnostics = [diagnostic];
					aiRewrite.command = { title: 'Suggest secure rewrite with AI', command: 'be.suggestRewrite', arguments: [target] };
					actions.push(aiRewrite);
				}
				const fix = quickFixes[ruleId];
				const replacement = fix?.apply(document.getText(diagnostic.range));
				if (fix && replacement !== undefined) {
					const quickFix = licenseStore.isPaid()
						? new vscode.CodeAction(fix.title, vscode.CodeActionKind.QuickFix)
						: new vscode.CodeAction(`SecureQuest Pro: ${fix.title}`, vscode.CodeActionKind.QuickFix);
					quickFix.diagnostics = [diagnostic];
					if (licenseStore.isPaid()) {
						const edit = new vscode.WorkspaceEdit();
						edit.replace(document.uri, diagnostic.range, replacement);
						quickFix.edit = edit;
						quickFix.isPreferred = true;
					} else {
						quickFix.command = {
							title: 'Upgrade to SecureQuest Pro',
							command: 'be.proFixTeaser',
							arguments: [fix.title],
						};
					}
					actions.push(quickFix);
				}
				// Learn from the real finding: open the mission that practises this rule. Not offered inside a
				// mission's own document, where the finding is the exercise.
				const practice = isMissionDocument(document)
					? undefined
					: practiceAction(diagnostic, ruleId, stateStore.getState().completedChallengeIds ?? [], licenseStore.isPaid());
				if (practice) {
					actions.push(practice);
				}
				const line = diagnostic.range.start.line;
				const lineStart = new vscode.Position(line, 0);
				const comment = ignoreComment(document, lineStart);
				if (comment) {
					const indent = document.lineAt(line).text.match(/^\s*/)?.[0] ?? '';
					const ignore = new vscode.CodeAction('Ignore this finding (securequest-ignore)', vscode.CodeActionKind.QuickFix);
					ignore.diagnostics = [diagnostic];
					const ignoreEdit = new vscode.WorkspaceEdit();
					ignoreEdit.insert(document.uri, lineStart, `${indent}${comment}\n`);
					ignore.edit = ignoreEdit;
					actions.push(ignore);
				}
				return actions;
			});
		},
	};
	// Every file the scanner reads, so findings in workflows, Dockerfiles and HTML get the menu too.
	return vscode.languages.registerCodeActionsProvider(
		[{ scheme: 'file' }, { scheme: 'untitled' }],
		codeActionProvider,
		{ providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }
	);
}
