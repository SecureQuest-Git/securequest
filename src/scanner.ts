import * as vscode from 'vscode';
import type { App } from './app';
import type { ProFeatures, TeamRuleScan } from './edition';
import { analyzeDocument, fileKindOf, hasFileKindOverride } from './engine/analyzer';
import { canonicalize } from './engine/canonicalize';
import { debounceByDocument } from './engine/debounce';
import { CONFIG_KINDS, TEMPLATE_FILE } from './engine/fileKinds';
import { badgeDefinitions } from './gamification/badges';
import { getTodayString } from './gamification/quests';
import { resolveFindings, TrackedFinding } from './gamification/resolution';
import { getPurchaseUrl } from './licensing/license';
import { createLimitLens } from './licensing/limitLens';
import { FREE_DAILY_SUGGESTION_LIMIT, UsageStore } from './licensing/usage';
import { describeFixes } from './rules/labels';
import { DAILY_FIX_XP_CAP } from './state/store';
import { showBadgePopup, showXPPopup } from './ui/webviewPanel';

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

export interface ScannerOptions {
	usageStore: UsageStore;
	proFeatures: ProFeatures | undefined;
	scanCustomRules(document: vscode.TextDocument): Promise<TeamRuleScan>;
	/** Called on every edit to a JavaScript or TypeScript document. */
	onCodeEdited(document: vscode.TextDocument): void;
}

/** Scans documents as they are opened, edited and saved, shows the findings, and rewards fixes. */
export function startScanner(app: App, { usageStore, proFeatures, scanCustomRules, onCodeEdited }: ScannerOptions) {
	const { context, stateStore, licenseStore, refreshQuestViews, isProfessionalView, currentTheme } = app;
	const diagnostics = vscode.languages.createDiagnosticCollection('be');
	const customDiagnostics = vscode.languages.createDiagnosticCollection('be-team-rules');
	const previousFindings = new Map<string, FindingSnapshot>();
	const seenFindingKeys = new Map<string, Set<string>>();
	const limitLens = createLimitLens(() => licenseStore.isPaid());
	let quotaMessageShownAt = 0;
	let capMessageShownOn = '';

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
		const document = event.document;
		if (['javascript', 'javascriptreact', 'typescript', 'typescriptreact'].includes(document.languageId)) {
			updateDiagnosticsAfterTyping(document);
			onCodeEdited(document);
		} else if (['file', 'untitled'].includes(document.uri.scheme) && (TEMPLATE_FILE.test(document.fileName) || hasFileKindOverride(document) || CONFIG_KINDS.includes(fileKindOf(document)))) {
			// A mission can be a workflow, Dockerfile or HTML page, and it has to be graded as it is edited too.
			updateDiagnosticsAfterTyping(document);
			onCodeEdited(document);
		}
	});
	// Saving scans every file type, so the limit line has to be able to appear in all of them.
	const limitLensRegistration = vscode.languages.registerCodeLensProvider([{ scheme: 'file' }, { scheme: 'untitled' }], limitLens);
	// The file that activated the extension is already open, so scan what is on screen now.
	scanVisibleEditors();

	const scanFileCommand = vscode.commands.registerCommand('be.scanFile', () => {
		const editor = vscode.window.activeTextEditor;
		if (!editor) {
			void vscode.window.showWarningMessage('No active file to scan.');
			return;
		}
		void runAnalysis(editor.document, 'scan');
	});

	return {
		/** Shows a document's current findings without rewarding anything, such as after the license changes. */
		updateDiagnostics,
		disposables: [diagnostics, customDiagnostics, saveListener, visibleEditorsListener, closeListener, changeListener, limitLens, limitLensRegistration, scanFileCommand],
	};
}
