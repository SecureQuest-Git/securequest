import * as vscode from 'vscode';
import { analyzeDocument } from '../engine/analyzer';
import { Challenge } from './challenges';

/** Suppressing the finding with an ignore comment or deleting the code does not count as a fix. */
export function isChallengeSolved(challenge: Challenge, document: vscode.TextDocument): boolean {
	const stillVulnerable = analyzeDocument(document, 'paid').some((finding) => finding.diagnostic.code === challenge.ruleId);
	return !stillVulnerable && challenge.requiredCode.test(document.getText());
}
