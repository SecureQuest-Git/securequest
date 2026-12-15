import * as vscode from 'vscode';
import type { LicenseStore } from './licensing/license';
import type { StateStore } from './state/store';
import type { Theme } from './ui/themes';

/** What activate() sets up once and shares with the scanner and the command modules. */
export interface App {
	context: vscode.ExtensionContext;
	stateStore: StateStore;
	licenseStore: LicenseStore;
	/** Redraws every SecureQuest view and the Bug Buddies after progress, settings or the license change. */
	refreshQuestViews(): void;
	isProfessionalView(): boolean;
	currentTheme(): Theme;
}
