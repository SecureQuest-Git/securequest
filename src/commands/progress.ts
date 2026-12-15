import * as vscode from 'vscode';
import type { App } from '../app';
import { QuestTemplate } from '../gamification/quests';
import { requirePaid } from '../licensing/gate';
import { rules } from '../rules';

/** Resetting progress and adding custom quests. */
export function registerProgressCommands({ stateStore, licenseStore, refreshQuestViews }: App): vscode.Disposable[] {
	const resetXPCommand = vscode.commands.registerCommand('be.resetXP', async () => {
		const confirm = 'Reset Progress';
		const choice = await vscode.window.showWarningMessage(
			'Reset all SecureQuest progress?',
			{ modal: true, detail: 'This permanently erases your XP, level, badges, streak, fix history and finished missions, including the code you saved for them.' },
			confirm
		);
		if (choice !== confirm) {
			return;
		}
		await stateStore.resetAll();
		refreshQuestViews();
		void vscode.window.showInformationMessage('Progress reset.');
	});

	const createCustomQuestCommand = vscode.commands.registerCommand('be.createCustomQuest', async () => {
		if (!await requirePaid('Custom quests', licenseStore)) {
			return;
		}
		const ruleChoice = await vscode.window.showQuickPick(rules.map((rule) => ({
			label: rule.id,
			description: rule.tier === 'paid' ? 'Pro rule' : 'Core rule',
		})), { placeHolder: 'Choose a rule to track' });
		if (!ruleChoice) {
			return;
		}
		const targetValue = await vscode.window.showInputBox({
			prompt: 'How many findings should this quest target? (1-10)',
			validateInput: (value) => /^([1-9]|10)$/.test(value) ? undefined : 'Enter a whole number from 1 to 10.',
		});
		if (!targetValue) {
			return;
		}
		const label = await vscode.window.showInputBox({
			prompt: 'Quest label',
			validateInput: (value) => value.trim().length >= 3 && value.trim().length <= 80 ? undefined : 'Use 3 to 80 characters.',
		});
		if (!label) {
			return;
		}
		const quest: QuestTemplate = {
			id: `custom-${Date.now()}`,
			ruleId: ruleChoice.label,
			target: Number(targetValue),
			label: label.trim(),
			bonusXP: 5,
		};
		await stateStore.addCustomQuest(quest);
		refreshQuestViews();
	});

	return [resetXPCommand, createCustomQuestCommand];
}
