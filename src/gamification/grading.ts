import * as vscode from 'vscode';
import { analyzeDocument, fileKindOf } from '../engine/analyzer';
import { Challenge, challengeLanguage } from './challenges';

/** Suppressing the finding with an ignore comment or deleting the code does not count as a fix. */
export function isChallengeSolved(challenge: Challenge, document: vscode.TextDocument): boolean {
	// The mission's own kind decides, so switching the editor language can't turn its rule off.
	const kind = challenge.fileKind ?? fileKindOf(document);
	const stillVulnerable = analyzeDocument(document, 'paid', kind).some((finding) => finding.diagnostic.code === challenge.ruleId);
	return !stillVulnerable && challenge.requiredCode.test(document.getText());
}

/**
 * Opens an untitled editor for a mission. Some languages, such as Terraform, only exist once an extension adds
 * them, so without one the mission opens as plain text; its file kind still picks the right rules.
 */
export async function openChallengeDocument(challenge: Challenge, content: string = challenge.vulnerableSnippet): Promise<vscode.TextDocument> {
	const wanted = challengeLanguage(challenge);
	const language = (await vscode.languages.getLanguages()).includes(wanted) ? wanted : 'plaintext';
	return vscode.workspace.openTextDocument({ language, content });
}
