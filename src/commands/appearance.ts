import * as vscode from 'vscode';
import type { App } from '../app';
import { requirePaid } from '../licensing/gate';
import { getPet, PET_STATE_KEY, PetController, pets, PETS_ENABLED_STATE_KEY } from '../ui/pets';
import { THEME_STATE_KEY } from '../ui/sidebarProvider';
import { themes } from '../ui/themes';

/** Themes and Bug Buddies. */
export function registerAppearanceCommands(app: App, petController: PetController): vscode.Disposable[] {
	const { context, licenseStore, refreshQuestViews, currentTheme } = app;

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

	return [pickThemeCommand, nextThemeCommand, togglePetsCommand, nextPetCommand];
}
