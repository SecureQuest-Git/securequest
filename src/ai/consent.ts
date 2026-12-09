import * as vscode from 'vscode';

/** Providers the user agreed to send code to for the Pro AI commands. */
export const AI_CONSENT_KEY = 'be.aiConsent';

/**
 * Privacy law lets people withdraw consent as easily as they gave it, so this command works on every tier
 * and in every build, including one without the Pro AI commands.
 */
export function registerRevokeAiConsent(context: vscode.ExtensionContext): vscode.Disposable {
	return vscode.commands.registerCommand('be.revokeAiConsent', async () => {
		await context.globalState.update(AI_CONSENT_KEY, undefined);
		void vscode.window.showInformationMessage('AI data sharing is off. SecureQuest will ask again before the next AI request.');
	});
}
