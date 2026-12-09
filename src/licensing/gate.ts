import * as vscode from 'vscode';
import { hasPro } from '../edition';
import { getPurchaseUrl, LicenseStore } from './license';

const MARKETPLACE_URL = 'https://marketplace.visualstudio.com/items?itemName=SecureQuest.securequest-vscode';

export async function requirePaid(featureName: string, licenseStore: LicenseStore): Promise<boolean> {
	if (!hasPro) {
		// A build of the open-source repository has no Pro code, so a license key can't unlock anything here.
		const choice = await vscode.window.showInformationMessage(
			`${featureName} is part of SecureQuest Pro, which isn't in this open-source build. Install SecureQuest from the VS Code Marketplace to use it.`,
			'Open Marketplace'
		);
		if (choice === 'Open Marketplace') {
			await vscode.env.openExternal(vscode.Uri.parse(MARKETPLACE_URL));
		}
		return false;
	}

	if (licenseStore.isPaid()) {
		return true;
	}

	const choice = await vscode.window.showInformationMessage(
		`${featureName} is a SecureQuest Pro feature.`,
		'Get Pro',
		'Enter License Key'
	);
	if (choice === 'Get Pro') {
		const purchaseUrl = getPurchaseUrl();
		if (purchaseUrl) {
			await vscode.env.openExternal(vscode.Uri.parse(purchaseUrl));
		} else {
			void vscode.window.showWarningMessage('Configure securequest.purchaseUrl to open the SecureQuest Pro page.');
		}
		return false;
	}
	if (choice === 'Enter License Key') {
		await vscode.commands.executeCommand('be.enterLicenseKey');
		return licenseStore.isPaid();
	}
	return false;
}
