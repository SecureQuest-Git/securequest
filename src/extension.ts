import * as vscode from 'vscode';
import { debounceByDocument } from './engine/debounce';
import { analyzeDocument, fileKindOf } from './engine/analyzer';
import { CONFIG_KINDS, TEMPLATE_FILE, WORKSPACE_SCAN_GLOB } from './engine/fileKinds';
import { canonicalize } from './engine/canonicalize';
import { isInJsxChildren } from './engine/jsxContext';
import { badgeDefinitions } from './gamification/badges';
import { resolveFindings, TrackedFinding } from './gamification/resolution';
import { challengeDefinitions, Challenge, challengeLanguage } from './gamification/challenges';
import { practiceAction } from './gamification/practice';
import { rules } from './rules';
import { createLicenseStore, getPurchaseUrl, LicenseStore } from './licensing/license';
import { requirePaid } from './licensing/gate';
import { createUsageStore, FREE_DAILY_SUGGESTION_LIMIT } from './licensing/usage';
import { createLimitLens } from './licensing/limitLens';
import { getTodayString, QuestTemplate } from './gamification/quests';
import { createStateStore, DAILY_FIX_XP_CAP } from './state/store';
import { ChallengesViewProvider, QuestLogProvider, THEME_STATE_KEY, ThemesViewProvider, TOGGLE_SKILL_SCORES_COMMAND } from './ui/sidebarProvider';
import { PROFESSIONAL_VIEW_CONTEXT, VIEW_MODE_STATE_KEY } from './ui/viewMode';
import { getTheme, themes } from './ui/themes';
import { getPet, PET_STATE_KEY, PetController, pets, PETS_ENABLED_STATE_KEY } from './ui/pets';
import { showBadgePopup, showXPPopup } from './ui/webviewPanel';
import { quickFixes } from './fixes/quickFixes';
import { describeFixes } from './rules/labels';
import { registerRevokeAiConsent } from './ai/consent';
import { FindingTarget, hasPro, loadProFeatures, PRO_ONLY_COMMANDS, ProFeatures, TeamRuleScan } from './edition';
import { isChallengeSolved } from './gamification/grading';
import { buildChallengeReview, CHALLENGE_REVIEW_SCHEME } from './gamification/challengeReview';

interface FindingSnapshot {
	tier: string;
	tracked: Array<TrackedFinding & { ruleSignature?: string }>;
	ignored: string[];
}

const DENIED_FIX_MESSAGES = {
	'value-still-present': 'No XP: the flagged value is still in this file. Move it out of the code to count it as fixed.',
	'file-emptied': "No XP: emptying a file doesn't count as fixing it.",
};

const PROFESSIONAL_DENIED_FIX_MESSAGES = {
	'value-still-present': 'Not counted as fixed: the flagged value is still in this file. Move it out of the code.',
	'file-emptied': 'Not counted as fixed: the file was emptied.',
};

/** Opening a huge file (a minified bundle, a log) shouldn't stall the editor; saving it still scans it. */
const MAX_OPEN_SCAN_CHARS = 1_000_000;

export function activate(context: vscode.ExtensionContext) {
	console.log('SecureQuest is now active.');

	const stateStore = createStateStore(context);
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
	const diagnostics = vscode.languages.createDiagnosticCollection('be');
	const customDiagnostics = vscode.languages.createDiagnosticCollection('be-team-rules');
	const previousFindings = new Map<string, FindingSnapshot>();
	const seenFindingKeys = new Map<string, Set<string>>();
	const challengeDocuments = new Map<string, Challenge>();
	// Mission reviews are read-only pages built from saved progress, so closing one never asks to save.
	const challengeReviewChanged = new vscode.EventEmitter<vscode.Uri>();
	const challengeReviewUri = (challengeId: string) => vscode.Uri.from({ scheme: CHALLENGE_REVIEW_SCHEME, path: `/${challengeId}.md` });
	const challengeReviewProvider = vscode.workspace.registerTextDocumentContentProvider(CHALLENGE_REVIEW_SCHEME, {
		onDidChange: challengeReviewChanged.event,
		provideTextDocumentContent(uri) {
			const challengeId = uri.path.replace(/^\//, '').replace(/\.md$/, '');
			const challenge = challengeDefinitions.find((entry) => entry.id === challengeId);
			const state = stateStore.getState();
			if (!challenge || !(state.completedChallengeIds ?? []).includes(challenge.id)) {
				return '# Mission review\n\nThis mission is not finished yet.\n';
			}
			return buildChallengeReview(challenge, state.challengeSolutions?.[challenge.id]);
		},
	});
	const limitLens = createLimitLens(() => licenseStore.isPaid());
	let quotaMessageShownAt = 0;
	let capMessageShownOn = '';

	function currentTheme() {
		return getTheme(context.globalState.get<string>(THEME_STATE_KEY, 'default'), licenseStore.isPaid());
	}

	function showQuotaReachedMessage() {
		const now = Date.now();
		if (now - quotaMessageShownAt < 60_000) {
			return;
		}
		quotaMessageShownAt = now;
		void vscode.window
			.showInformationMessage(
				`Free tier limit reached (${FREE_DAILY_SUGGESTION_LIMIT} suggestions/day). Upgrade for unlimited hints.`,
				'Get Pro',
				'Enter License Key'
			)
			.then((choice) => {
				if (choice === 'Get Pro') {
					const purchaseUrl = getPurchaseUrl();
					if (purchaseUrl) {
						void vscode.env.openExternal(vscode.Uri.parse(purchaseUrl));
					} else {
						void vscode.window.showWarningMessage('Configure securequest.purchaseUrl to open the SecureQuest Pro page.');
					}
				}
				if (choice === 'Enter License Key') {
					void vscode.commands.executeCommand('be.enterLicenseKey');
				}
			});
	}

	function updateDiagnostics(document: vscode.TextDocument) {
		const tier = licenseStore.getTier();
		const allFindings = analyzeDocument(document, tier);
		const documentKey = document.uri.toString();
		const allKeys = new Set(allFindings.map((finding) => finding.key));
		const tracked = allFindings.filter((finding) => !finding.ignored);

		let visible = tracked;
		let hidden = 0;
		if (tier === 'free') {
			const seen = seenFindingKeys.get(documentKey) ?? usageStore.getSeenToday(documentKey);
			const seenBefore = seen.size;
			for (const key of seen) {
				if (!allKeys.has(key)) {
					seen.delete(key);
				}
			}
			const forgotten = seenBefore - seen.size;
			const remaining = usageStore.getRemainingFree();
			const alreadySeen = tracked.filter((finding) => seen.has(finding.key));
			const brandNew = tracked.filter((finding) => !seen.has(finding.key));
			const newlySurfaced = brandNew.slice(0, remaining);

			newlySurfaced.forEach((finding) => seen.add(finding.key));
			seenFindingKeys.set(documentKey, seen);

			if (newlySurfaced.length > 0 || forgotten > 0) {
				void usageStore.recordSuggestionsShown(documentKey, seen, newlySurfaced.length);
			}
			hidden = brandNew.length - newlySurfaced.length;
			if (hidden > 0) {
				showQuotaReachedMessage();
			}

			visible = [...alreadySeen, ...newlySurfaced];
		}

		limitLens.setHidden(document.uri, hidden);
		diagnostics.set(document.uri, visible.map((finding) => finding.diagnostic));
		return { findings: allFindings, visibleCount: visible.length };
	}

	/**
	 * 'save' compares against the last scan and awards XP for fixes. 'open' only shows the findings and
	 * records them as the starting point, so opening a file never awards XP or shows a popup. 'scan' is the
	 * Scan Current File command. It may see unsaved edits, so it also leaves fixes for the next save to reward.
	 */
	async function runAnalysis(document: vscode.TextDocument, trigger: 'save' | 'open' | 'scan'): Promise<void> {
		const tier = licenseStore.getTier();
		const { findings, visibleCount } = updateDiagnostics(document);
		const { findings: customFindings, signatures } = await scanCustomRules(document);
		customDiagnostics.set(document.uri, customFindings.filter((finding) => !finding.ignored).map((finding) => finding.diagnostic));
		const allFindings = [...findings, ...customFindings];
		const tracked = allFindings.filter((finding) => !finding.ignored).map((finding) => ({
			ruleId: finding.ruleId,
			xp: finding.xp,
			fingerprint: finding.fingerprint,
			evidence: finding.evidence,
			ruleSignature: signatures.get(finding.ruleId),
		}));
		const documentKey = document.uri.toString();
		const previous = previousFindings.get(documentKey);
		if (!previous && trigger !== 'open' && (visibleCount > 0 || customFindings.some((finding) => !finding.ignored))) {
			void vscode.window.showInformationMessage('Security issue detected.');
		}
		if (trigger !== 'save') {
			if (!previous) {
				previousFindings.set(documentKey, { tier, tracked, ignored: allFindings.filter((finding) => finding.ignored).map((finding) => finding.fingerprint) });
			}
			if (isProfessionalView()) {
				proFeatures?.documentAnalyzed(document, allFindings);
			}
			return;
		}
		if (previous) {
			// A finding that vanished because the checks changed wasn't fixed: a Pro license lapsing
			// removes the Pro rules, and editing a team rule can make its matches disappear.
			const comparable = previous.tier === tier
				? previous.tracked.filter((finding) => !finding.ruleId.startsWith('team-') || finding.ruleSignature === signatures.get(finding.ruleId))
				: [];
			const text = document.getText();
			const { resolved, denied } = resolveFindings(comparable, allFindings, { text, canonicalText: canonicalize(text).text }, previous.ignored);
			for (const { reason } of denied) {
				void vscode.window.showInformationMessage((isProfessionalView() ? PROFESSIONAL_DENIED_FIX_MESSAGES : DENIED_FIX_MESSAGES)[reason]);
			}
			if (resolved.length > 0) {
				const resolvedFixes = resolved.map((finding) => ({ ruleId: finding.ruleId, xp: finding.xp, key: finding.fingerprint }));
				void stateStore.recordFixes(resolvedFixes).then(({ newBadges, xpAwarded, cappedFixes }) => {
					refreshQuestViews();
					if (isProfessionalView()) {
						return;
					}
					if (xpAwarded > 0) {
						showXPPopup(context, describeFixes(resolvedFixes), xpAwarded, currentTheme());
					}
					if (cappedFixes) {
						const today = getTodayString();
						if (capMessageShownOn !== today) {
							capMessageShownOn = today;
							void vscode.window.showInformationMessage(`You've reached today's limit of ${DAILY_FIX_XP_CAP} XP from fixes. Your fixes still count for your code, and XP resumes tomorrow.`);
						}
					}
					if (newBadges.length > 0) {
						const unlockedBadges = badgeDefinitions.filter((badge) => newBadges.includes(badge.id));
						setTimeout(() => showBadgePopup(context, unlockedBadges, currentTheme()), 700);
					}
				});
			}
		}

		previousFindings.set(documentKey, { tier, tracked, ignored: allFindings.filter((finding) => finding.ignored).map((finding) => finding.fingerprint) });
		if (isProfessionalView()) {
			proFeatures?.documentAnalyzed(document, allFindings);
		}
	}

	const saveListener = vscode.workspace.onDidSaveTextDocument((document) => { void runAnalysis(document, 'save'); });
	// Scan files when they appear in an editor, so findings (and the pets) show up without a save.
	// Only files shown in an editor count: documents other extensions open in the background don't.
	const scannedOnOpen = new Set<string>();
	const scanVisibleEditors = () => {
		for (const editor of vscode.window.visibleTextEditors) {
			const document = editor.document;
			const key = document.uri.toString();
			if (scannedOnOpen.has(key) || !['file', 'untitled'].includes(document.uri.scheme) || document.getText().length > MAX_OPEN_SCAN_CHARS) {
				continue;
			}
			scannedOnOpen.add(key);
			void runAnalysis(document, 'open');
		}
	};
	const visibleEditorsListener = vscode.window.onDidChangeVisibleTextEditors(scanVisibleEditors);
	const closeListener = vscode.workspace.onDidCloseTextDocument((document) => { scannedOnOpen.delete(document.uri.toString()); });
	const updateDiagnosticsAfterTyping = debounceByDocument(updateDiagnostics, 500);
	const changeListener = vscode.workspace.onDidChangeTextDocument((event) => {
		if (['javascript', 'javascriptreact', 'typescript', 'typescriptreact'].includes(event.document.languageId)) {
			updateDiagnosticsAfterTyping(event.document);
			void gradeChallengeDocument(event.document);
		} else if (['file', 'untitled'].includes(event.document.uri.scheme) && (TEMPLATE_FILE.test(event.document.fileName) || CONFIG_KINDS.includes(fileKindOf(event.document)))) {
			updateDiagnosticsAfterTyping(event.document);
		}
	});
	const questLogView = vscode.window.registerWebviewViewProvider('be.questLog', questLogProvider);
	const challengesView = vscode.window.registerWebviewViewProvider('be.challenges', challengesViewProvider);
	const themesView = vscode.window.registerWebviewViewProvider('be.themes', themesViewProvider);
	void syncViewMode();
	// Saving scans every file type, so the limit line has to be able to appear in all of them.
	const limitLensRegistration = vscode.languages.registerCodeLensProvider([{ scheme: 'file' }, { scheme: 'untitled' }], limitLens);
	context.subscriptions.push(diagnostics, customDiagnostics, saveListener, visibleEditorsListener, closeListener, changeListener, questLogView, challengesView, themesView, petController, limitLens, limitLensRegistration);
	// The file that activated the extension is already open, so scan what is on screen now.
	scanVisibleEditors();

	async function gradeChallengeDocument(document: vscode.TextDocument): Promise<void> {
		const documentKey = document.uri.toString();
		const challenge = challengeDocuments.get(documentKey);
		if (!challenge || !isChallengeSolved(challenge, document)) {
			return;
		}
		challengeDocuments.delete(documentKey);
		const replay = (stateStore.getState().completedChallengeIds ?? []).includes(challenge.id);
		const result = await stateStore.completeChallenge(challenge.id, challenge.xpReward, document.getText());
		refreshQuestViews();
		challengeReviewChanged.fire(challengeReviewUri(challenge.id));
		if (replay) {
			// XP is paid once per mission, so a replay ends with a note instead of a 0 XP popup.
			void vscode.window.showInformationMessage(`Replay complete: ${challenge.title}. Your new fix is saved for review.`, 'Review').then((choice) => {
				if (choice === 'Review') {
					void vscode.commands.executeCommand('be.reviewChallenge', challenge.id);
				}
			});
			// A replay can still extend the streak far enough to earn a streak badge.
			if (result.newBadges.length > 0 && !isProfessionalView()) {
				showBadgePopup(context, badgeDefinitions.filter((badge) => result.newBadges.includes(badge.id)), currentTheme());
			}
			return;
		}
		if (isProfessionalView()) {
			return;
		}
		showXPPopup(context, 'Mission complete!', result.xpAwarded, currentTheme());
		if (result.newBadges.length > 0) {
			const unlockedBadges = badgeDefinitions.filter((badge) => result.newBadges.includes(badge.id));
			showBadgePopup(context, unlockedBadges, currentTheme());
		}
	}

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
				const practice = challengeDocuments.has(document.uri.toString())
					? undefined
					: practiceAction(diagnostic, ruleId, stateStore.getState().completedChallengeIds ?? [], licenseStore.isPaid());
				if (practice) {
					actions.push(practice);
				}
				const line = diagnostic.range.start.line;
				const indent = document.lineAt(line).text.match(/^\s*/)?.[0] ?? '';
				const ignore = new vscode.CodeAction('Ignore this finding (securequest-ignore)', vscode.CodeActionKind.QuickFix);
				ignore.diagnostics = [diagnostic];
				const ignoreEdit = new vscode.WorkspaceEdit();
				const lineStart = new vscode.Position(line, 0);
				// A .ts file can't hold JSX, and its `<Type>value` casts look like tags.
				const inJsx = document.languageId !== 'typescript' && isInJsxChildren(document.getText(), document.offsetAt(lineStart));
				ignoreEdit.insert(document.uri, lineStart, `${indent}${inJsx ? '{/* securequest-ignore */}' : '// securequest-ignore'}\n`);
				ignore.edit = ignoreEdit;
				actions.push(ignore);
				return actions;
			});
		},
	};
	context.subscriptions.push(vscode.languages.registerCodeActionsProvider(
		[{ language: 'javascript' }, { language: 'javascriptreact' }, { language: 'typescript' }, { language: 'typescriptreact' }],
		codeActionProvider,
		{ providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }
	));

	const scanFileCommand = vscode.commands.registerCommand('be.scanFile', () => {
		const editor = vscode.window.activeTextEditor;
		if (!editor) {
			void vscode.window.showWarningMessage('No active file to scan.');
			return;
		}
		void runAnalysis(editor.document, 'scan');
	});

	async function activateKey(key: string): Promise<void> {
		const result = await licenseStore.activate(key);
		if (result === 'ok' && !hasPro) {
			void vscode.window.showInformationMessage('License key accepted. This is the open-source build of SecureQuest, which has no Pro features: install SecureQuest from the VS Code Marketplace to use them.');
		} else if (result === 'ok') {
			const openDashboard = 'Open Professional Dashboard';
			void vscode.window.showInformationMessage('SecureQuest Pro activated. OWASP Top 10 checks, AI help, challenge missions, and the professional dashboard unlocked.', openDashboard).then((choice) => {
				if (choice === openDashboard && !isProfessionalView()) {
					void vscode.commands.executeCommand('be.toggleProfessionalView');
				}
			});
		} else if (result === 'invalid') {
			void vscode.window.showWarningMessage("That license key wasn't recognized, or the membership has ended.");
		} else {
			void vscode.window.showWarningMessage("Couldn't reach the license server. Check your connection and try again.");
		}
		refreshQuestViews();
		const editor = vscode.window.activeTextEditor;
		if (editor) {
			updateDiagnostics(editor.document);
		}
	}

	const enterLicenseCommand = vscode.commands.registerCommand('be.enterLicenseKey', async () => {
		const key = await vscode.window.showInputBox({
			prompt: 'Enter your SecureQuest Pro license key',
			placeHolder: 'License key from your Gumroad receipt',
			ignoreFocusOut: true,
		});
		if (key) {
			await activateKey(key.trim());
		}
	});
	const upgradeCommand = vscode.commands.registerCommand('be.upgrade', async () => {
		const purchaseUrl = getPurchaseUrl();
		if (purchaseUrl) {
			await vscode.env.openExternal(vscode.Uri.parse(purchaseUrl));
		} else {
			void vscode.window.showWarningMessage('Configure securequest.purchaseUrl to open the SecureQuest Pro page.');
		}
	});
	const uriHandler = vscode.window.registerUriHandler({
		async handleUri(uri: vscode.Uri): Promise<void> {
			if (uri.path !== '/activate') {
				return;
			}
			const key = new URLSearchParams(uri.query).get('key')?.trim();
			if (!key) {
				return;
			}
			const choice = await vscode.window.showInformationMessage(
				`Activate SecureQuest Pro with the license key ending in ${key.slice(-4)}?`,
				'Activate'
			);
			if (choice === 'Activate') {
				await activateKey(key);
			}
		},
	});

	const proFixTeaserCommand = vscode.commands.registerCommand('be.proFixTeaser', async (fixTitle: string) => {
		await requirePaid(fixTitle ?? 'One-click quick fixes', licenseStore);
	});

	async function revalidateLicense(): Promise<void> {
		try {
			if (await licenseStore.refreshIfStale()) {
				refreshQuestViews();
				void vscode.window.showInformationMessage(
					'SecureQuest Pro is no longer active: the license is inactive, or it could not be verified for 7 days. Enter your license key again to restore Pro.',
					'Enter License Key'
				).then((choice) => {
					if (choice === 'Enter License Key') {
						void vscode.commands.executeCommand('be.enterLicenseKey');
					}
				});
			}
		} catch (error) {
			console.error('Could not refresh the SecureQuest license state.', error);
			void vscode.window.showErrorMessage('Could not refresh the SecureQuest license state. Please try again.');
		}
	}
	void revalidateLicense();
	const revalidateTimer = setInterval(() => { void revalidateLicense(); }, 6 * 60 * 60 * 1000);
	context.subscriptions.push(uriHandler, { dispose: () => clearInterval(revalidateTimer) });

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

	const pickThemeCommand = vscode.commands.registerCommand('be.pickTheme', async () => {
		if (!await requirePaid('Theme packs', licenseStore)) {
			return;
		}
		const choice = await vscode.window.showQuickPick(themes.map((theme) => ({ label: theme.name, description: theme.id })), {
			placeHolder: 'Choose a SecureQuest theme',
		});
		if (!choice) {
			return;
		}
		await context.globalState.update(THEME_STATE_KEY, choice.description);
		refreshQuestViews();
	});

	const nextThemeCommand = vscode.commands.registerCommand('be.nextTheme', async () => {
		if (!await requirePaid('Extra themes', licenseStore)) {
			return;
		}
		const index = themes.findIndex((theme) => theme.id === currentTheme().id);
		await context.globalState.update(THEME_STATE_KEY, themes[(index + 1) % themes.length].id);
		refreshQuestViews();
	});

	const togglePetsCommand = vscode.commands.registerCommand('be.togglePets', async () => {
		const enabled = !petController.isEnabled();
		await context.globalState.update(PETS_ENABLED_STATE_KEY, enabled);
		refreshQuestViews();
		void vscode.window.setStatusBarMessage(enabled ? 'Bug Buddies are on.' : 'Bug Buddies are off.', 2500);
	});

	const nextPetCommand = vscode.commands.registerCommand('be.nextPet', async () => {
		if (!await requirePaid('Extra Bug Buddies', licenseStore)) {
			return;
		}
		const current = getPet(context.globalState.get<string>(PET_STATE_KEY), true);
		const index = pets.findIndex((pet) => pet.id === current.id);
		await context.globalState.update(PET_STATE_KEY, pets[(index + 1) % pets.length].id);
		await context.globalState.update(PETS_ENABLED_STATE_KEY, true);
		refreshQuestViews();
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

	const startChallengeCommand = vscode.commands.registerCommand('be.startChallenge', async (challengeId?: string) => {
		if (!await requirePaid('Challenge missions', licenseStore)) {
			return;
		}
		const completed = new Set(stateStore.getState().completedChallengeIds ?? []);
		// Finished missions stay in the list so they can be replayed for practice; XP is only paid the first time.
		const ordered = [
			...challengeDefinitions.filter((challenge) => !completed.has(challenge.id)),
			...challengeDefinitions.filter((challenge) => completed.has(challenge.id)),
		];
		const challenge = challengeDefinitions.find((entry) => entry.id === challengeId) ?? (await vscode.window.showQuickPick(ordered.map((entry) => ({
			label: completed.has(entry.id) ? `$(check) ${entry.title}` : entry.title,
			description: completed.has(entry.id) ? 'Done: replay for practice, no XP' : `${entry.xpReward} XP`,
			detail: entry.category,
			challenge: entry,
		})), { placeHolder: completed.size === challengeDefinitions.length ? 'All missions are done. Pick one to replay for practice.' : 'Choose a challenge mission' }))?.challenge;
		if (!challenge) {
			return;
		}
		const document = await vscode.workspace.openTextDocument({ language: challengeLanguage(challenge), content: challenge.vulnerableSnippet });
		challengeDocuments.set(document.uri.toString(), challenge);
		await vscode.window.showTextDocument(document, { preview: false });
		const replayNote = completed.has(challenge.id) ? ' (Replay: no XP this time.)' : '';
		void vscode.window.showInformationMessage(`Hint: ${challenge.hint}${replayNote}`);
	});

	const reviewChallengeCommand = vscode.commands.registerCommand('be.reviewChallenge', async (challengeId?: string) => {
		const completed = new Set(stateStore.getState().completedChallengeIds ?? []);
		const finished = challengeDefinitions.filter((challenge) => completed.has(challenge.id));
		if (finished.length === 0) {
			void vscode.window.showInformationMessage('Finish a challenge mission first, then you can review it here.');
			return;
		}
		// Only finished missions: reviewing shows a worked fix, which would give away an unsolved one.
		const challenge = finished.find((entry) => entry.id === challengeId) ?? (await vscode.window.showQuickPick(finished.map((entry) => ({
			label: entry.title,
			description: entry.category,
			challenge: entry,
		})), { placeHolder: 'Choose a finished mission to review' }))?.challenge;
		if (!challenge) {
			return;
		}
		const uri = challengeReviewUri(challenge.id);
		try {
			await vscode.commands.executeCommand('markdown.showPreview', uri);
		} catch {
			// Without the built-in Markdown extension, the page still reads fine as plain text.
			await vscode.window.showTextDocument(await vscode.workspace.openTextDocument(uri), { preview: true });
		}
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

	if (context.extensionMode === vscode.ExtensionMode.Development) {
		const devScan = vscode.commands.registerCommand('be.devScanWorkspace', async () => {
			const output = vscode.window.createOutputChannel('SecureQuest dev scan');
			output.show();
			const files = await vscode.workspace.findFiles(
				WORKSPACE_SCAN_GLOB,
				'**/{node_modules,dist,build,out,.next,coverage}/**',
				500
			);
			const perRule = new Map<string, number>();
			for (const uri of files) {
				const document = await vscode.workspace.openTextDocument(uri);
				if (document.getText().length > 200_000) {
					continue;
				}
				const start = performance.now();
				const findings = analyzeDocument(document, 'paid');
				const elapsed = performance.now() - start;
				if (elapsed > 100) {
					output.appendLine(`SLOW ${Math.round(elapsed)}ms ${uri.fsPath}`);
				}
				for (const finding of findings) {
					const ruleId = String(finding.diagnostic.code);
					const sampled = perRule.get(ruleId) ?? 0;
					if (sampled >= 20) {
						continue;
					}
					perRule.set(ruleId, sampled + 1);
					const snippet = document.getText(finding.diagnostic.range).slice(0, 80).replace(/\s+/g, ' ');
					output.appendLine(`${ruleId}\t${uri.fsPath}:${finding.diagnostic.range.start.line + 1}\t${snippet}`);
				}
			}
			output.appendLine('--- totals (sampled, up to 20 findings per rule across the workspace) ---');
			for (const [ruleId, count] of perRule) {
				output.appendLine(`${ruleId}: ${count}`);
			}
		});
		context.subscriptions.push(devScan);
	}

	context.subscriptions.push(
		scanFileCommand,
		enterLicenseCommand,
		upgradeCommand,
		proFixTeaserCommand,
		resetXPCommand,
		pickThemeCommand,
		nextThemeCommand,
		togglePetsCommand,
		nextPetCommand,
		createCustomQuestCommand,
		startChallengeCommand,
		reviewChallengeCommand,
		challengeReviewProvider,
		challengeReviewChanged,
		toggleProfessionalViewCommand,
		toggleSkillScoresCommand,
		registerRevokeAiConsent(context),
		...(proFeatures?.disposables ?? registerFreeEditionStubs(licenseStore))
	);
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
