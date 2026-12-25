import * as vscode from 'vscode';
import type { App } from '../app';
import { hasPro } from '../edition';
import { requirePaid } from '../licensing/gate';
import { getPurchaseUrl } from '../licensing/license';

/** Entering, removing and rechecking the license key, activation links, and the upgrade buttons. */
export function registerLicenseCommands(app: App, updateDiagnostics: (document: vscode.TextDocument) => unknown): vscode.Disposable[] {
	const { licenseStore, refreshQuestViews, isProfessionalView } = app;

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
		} else if (result === 'disabled') {
			void vscode.window.showWarningMessage('This license key has been disabled, which usually means its payment was refunded. If you have an active membership, email support@securequest.dev and we\'ll turn it back on.');
		} else if (result === 'invalid') {
			void vscode.window.showWarningMessage("That license key wasn't recognized, or the membership has ended.");
		} else {
			void vscode.window.showWarningMessage("Couldn't reach the license server. Check your connection and try again.");
		}
		refreshAfterLicenseChange();
	}

	function refreshAfterLicenseChange(): void {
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
	const removeLicenseCommand = vscode.commands.registerCommand('be.removeLicenseKey', async () => {
		const confirm = 'Remove License Key';
		const choice = await vscode.window.showWarningMessage(
			'Remove your saved SecureQuest Pro license key?',
			{ modal: true, detail: "This turns Pro off in this editor. It doesn't cancel your subscription, and you can enter the key again later." },
			confirm
		);
		if (choice !== confirm) {
			return;
		}
		await licenseStore.deactivate();
		refreshAfterLicenseChange();
		void vscode.window.showInformationMessage('License key removed.');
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

	return [
		enterLicenseCommand,
		removeLicenseCommand,
		upgradeCommand,
		proFixTeaserCommand,
		uriHandler,
		{ dispose: () => clearInterval(revalidateTimer) },
	];
}
