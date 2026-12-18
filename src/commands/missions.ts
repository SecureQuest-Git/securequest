import * as vscode from 'vscode';
import type { App } from '../app';
import { badgeDefinitions } from '../gamification/badges';
import { buildChallengeReview, CHALLENGE_REVIEW_SCHEME } from '../gamification/challengeReview';
import { setFileKindOverride } from '../engine/analyzer';
import { Challenge, challengeDefinitions } from '../gamification/challenges';
import { isChallengeSolved, openChallengeDocument } from '../gamification/grading';
import { requirePaid } from '../licensing/gate';
import { showBadgePopup, showXPPopup } from '../ui/webviewPanel';

/** Challenge missions: starting, grading, replaying and reviewing them. */
export function registerMissions(app: App) {
	const { context, stateStore, licenseStore, refreshQuestViews, isProfessionalView, currentTheme } = app;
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
		const document = await openChallengeDocument(challenge);
		challengeDocuments.set(document.uri.toString(), challenge);
		// Live findings in the editor follow the mission's file kind too, not just the grading.
		setFileKindOverride(document.uri, challenge.fileKind);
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

	const closeMissionListener = vscode.workspace.onDidCloseTextDocument((document) => {
		const key = document.uri.toString();
		if (challengeDocuments.delete(key)) {
			setFileKindOverride(document.uri, undefined);
		}
	});

	return {
		gradeChallengeDocument,
		isMissionDocument: (document: vscode.TextDocument) => challengeDocuments.has(document.uri.toString()),
		disposables: [challengeReviewProvider, challengeReviewChanged, startChallengeCommand, reviewChallengeCommand, closeMissionListener],
	};
}
