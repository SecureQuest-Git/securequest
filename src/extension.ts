import * as vscode from 'vscode';
import { registerRevokeAiConsent } from './ai/consent';
import type { App } from './app';
import { registerAppearanceCommands } from './commands/appearance';
import { registerDevScan } from './commands/devScan';
import { registerLicenseCommands } from './commands/license';
import { registerMissions } from './commands/missions';
import { registerProgressCommands } from './commands/progress';
import { loadProFeatures, PRO_ONLY_COMMANDS, ProFeatures, TeamRuleScan } from './edition';
import { analyzeDocument } from './engine/analyzer';
import { registerCodeActions } from './fixes/codeActions';
import { quickFixes } from './fixes/quickFixes';
import { requirePaid } from './licensing/gate';
import { createLicenseStore, LicenseStore } from './licensing/license';
import { createUsageStore } from './licensing/usage';
import { startScanner } from './scanner';
import { createStateStore } from './state/store';
import { PetController } from './ui/pets';
import { ChallengesViewProvider, QuestLogProvider, THEME_STATE_KEY, ThemesViewProvider, TOGGLE_SKILL_SCORES_COMMAND } from './ui/sidebarProvider';
import { getTheme } from './ui/themes';
import { PROFESSIONAL_VIEW_CONTEXT, VIEW_MODE_STATE_KEY } from './ui/viewMode';

export function activate(context: vscode.ExtensionContext) {
	console.log('SecureQuest is now active.');

	const stateStore = createStateStore(context, { onRestored: () => refreshQuestViews() });
	const licenseStore = createLicenseStore(context);
	const usageStore = createUsageStore(context);
	const questLogProvider = new QuestLogProvider(context, stateStore, licenseStore, usageStore);
	const challengesViewProvider = new ChallengesViewProvider(context, stateStore, licenseStore);
	const themesViewProvider = new ThemesViewProvider(context, licenseStore);
	// Pro commands and views. Undefined in a build of the open-source repository, which has no src/pro.
	const proFeatures: ProFeatures | undefined = loadProFeatures()?.activateProFeatures({
		context,
		licenseStore,
		stateStore,
		analyzeAll: async (document) => [...analyzeDocument(document, 'paid'), ...(await scanCustomRules(document)).findings],
		refreshViews: () => refreshQuestViews(),
	});
	const scanCustomRules = (document: vscode.TextDocument): Promise<TeamRuleScan> =>
		proFeatures?.scanTeamRules(document) ?? Promise.resolve({ findings: [], signatures: new Map<string, string>() });
	const isProfessionalView = () => proFeatures !== undefined && licenseStore.isPaid() && context.globalState.get<string>(VIEW_MODE_STATE_KEY, 'game') === 'professional';
	const syncViewMode = () => vscode.commands.executeCommand('setContext', PROFESSIONAL_VIEW_CONTEXT, isProfessionalView());
	const petController = new PetController(context, () => licenseStore.isPaid(), isProfessionalView);
	const refreshQuestViews = () => {
		questLogProvider.refresh();
		challengesViewProvider.refresh();
		themesViewProvider.refresh();
		proFeatures?.refresh();
		petController.refresh();
		void syncViewMode();
	};
	const app: App = {
		context,
		stateStore,
		licenseStore,
		refreshQuestViews,
		isProfessionalView,
		currentTheme: () => getTheme(context.globalState.get<string>(THEME_STATE_KEY, 'default'), licenseStore.isPaid()),
	};

	const questLogView = vscode.window.registerWebviewViewProvider('be.questLog', questLogProvider);
	const challengesView = vscode.window.registerWebviewViewProvider('be.challenges', challengesViewProvider);
	const themesView = vscode.window.registerWebviewViewProvider('be.themes', themesViewProvider);
	void syncViewMode();

	const missions = registerMissions(app);
	const scanner = startScanner(app, {
		usageStore,
		proFeatures,
		scanCustomRules,
		onCodeEdited: (document) => { void missions.gradeChallengeDocument(document); },
	});
	const toggleSkillScoresCommand = vscode.commands.registerCommand(TOGGLE_SKILL_SCORES_COMMAND, () => questLogProvider.toggleSkillScores());
	const toggleProfessionalViewCommand = vscode.commands.registerCommand('be.toggleProfessionalView', async () => {
		const switchingToProfessional = !isProfessionalView();
		if (switchingToProfessional && !await requirePaid('Professional view', licenseStore)) {
			return;
		}
		await context.globalState.update(VIEW_MODE_STATE_KEY, switchingToProfessional ? 'professional' : 'game');
		refreshQuestViews();
		await syncViewMode();
		await vscode.commands.executeCommand(switchingToProfessional ? 'be.dashboard.focus' : 'be.questLog.focus').then(undefined, () => undefined);
	});

	context.subscriptions.push(
		questLogView,
		challengesView,
		themesView,
		petController,
		...missions.disposables,
		...scanner.disposables,
		registerCodeActions(app, missions.isMissionDocument),
		...registerLicenseCommands(app, scanner.updateDiagnostics),
		...registerProgressCommands(app),
		...registerAppearanceCommands(app, petController),
		toggleProfessionalViewCommand,
		toggleSkillScoresCommand,
		registerRevokeAiConsent(context),
		...(proFeatures?.disposables ?? registerFreeEditionStubs(licenseStore))
	);
	if (context.extensionMode === vscode.ExtensionMode.Development) {
		context.subscriptions.push(registerDevScan());
	}
}

export function deactivate() {}

/** In a build without the Pro module, the Pro commands in package.json still need an answer. */
function registerFreeEditionStubs(licenseStore: LicenseStore): vscode.Disposable[] {
	return PRO_ONLY_COMMANDS.map((command) => vscode.commands.registerCommand(command, async () => {
		await requirePaid('This feature', licenseStore);
	}));
}

export function getQuickFix(text: string, ruleId: string): string | undefined {
	return quickFixes[ruleId]?.apply(text);
}
