import * as vscode from 'vscode';
import { Challenge, challengeDefinitions, practiceChallengeFor } from './challenges';

/**
 * The quick-fix entry that opens the mission practising a finding's rule, so a real finding leads straight to a
 * lesson on it. Free users see it labelled as Pro; the command then offers the upgrade.
 */
export function practiceAction(diagnostic: vscode.Diagnostic, ruleId: string, completedIds: readonly string[], paid: boolean, challenges: readonly Challenge[] = challengeDefinitions): vscode.CodeAction | undefined {
	const mission = practiceChallengeFor(ruleId, completedIds, challenges);
	if (!mission) {
		return undefined;
	}
	const replay = completedIds.includes(mission.id) ? ' (replay)' : '';
	const prefix = paid ? '' : 'SecureQuest Pro: ';
	const action = new vscode.CodeAction(`${prefix}Practice this: ${mission.title}${replay}`, vscode.CodeActionKind.QuickFix);
	action.diagnostics = [diagnostic];
	action.command = { title: 'Practice this', command: 'be.startChallenge', arguments: [mission.id] };
	return action;
}
