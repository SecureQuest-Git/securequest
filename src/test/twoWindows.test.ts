import * as assert from 'assert';
import * as vscode from 'vscode';
import { createStateStore } from '../state/store';

const RECHECK_MS = 10;
/** Long enough for a store to look again (up to 1.5 times RECHECK_MS) and restore what it lost. */
const recheck = () => new Promise((resolve) => setTimeout(resolve, RECHECK_MS * 10));

async function recheckUntil(done: () => boolean): Promise<void> {
	for (let waited = 0; !done(); waited += 1) {
		assert.ok(waited < 1000, 'the lost save was never restored');
		await new Promise((resolve) => setTimeout(resolve, 1));
	}
}

/**
 * Two VS Code windows sharing one saved state, as measured in VS Code 1.150:
 * - each window has its own copy of the extension's whole globalState, and reads only that copy
 * - update() saves the whole copy, not just the changed key
 * - other windows receive a save a moment later (200 to 300 ms), and the last save wins
 * sync() stands for that moment passing.
 */
function openTwoWindows(onRestored?: () => void) {
	let saved = '{}';
	const copies: Array<Record<string, unknown>> = [{}, {}];
	const openWindow = (index: number) => {
		const globalState = {
			get: (key: string, fallback?: unknown) => copies[index][key] ?? fallback,
			update: async (key: string, value: unknown) => {
				copies[index] = { ...copies[index], [key]: value };
				saved = JSON.stringify(copies[index]);
			},
		};
		return { globalState, store: createStateStore({ globalState } as unknown as vscode.ExtensionContext, { recheckAfterMs: RECHECK_MS, onRestored }) };
	};
	const sync = () => copies.forEach((_, index) => { copies[index] = JSON.parse(saved) as Record<string, unknown>; });
	return { first: openWindow(0), second: openWindow(1), sync };
}

// No daily quest uses this rule, so a quest bonus can't change the totals.
const fix = (key: string) => [{ ruleId: 'two-window-rule', xp: 10, key }];

suite('two VS Code windows', () => {
	test('fixes saved one after the other both count', async () => {
		const { first, second, sync } = openTwoWindows();
		await first.store.recordFixes(fix('a'));
		sync();
		await second.store.recordFixes(fix('b'));
		sync();
		assert.strictEqual(first.store.getState().xp, 20);
		assert.strictEqual(second.store.getState().xp, 20);
	});

	test('fixes saved at the same moment both count, once each', async () => {
		let restored = 0;
		const { first, second, sync } = openTwoWindows(() => { restored += 1; });
		await first.store.recordFixes(fix('a'));
		await second.store.recordFixes(fix('b'));
		sync();
		assert.strictEqual(first.store.getState().xp, 10, 'the first save should be lost until it is restored');
		await recheck();
		sync();
		await recheck();
		for (const { store } of [first, second]) {
			const state = store.getState();
			assert.strictEqual(state.xp, 20);
			assert.strictEqual(state.vulnerabilitiesFixed, 2);
			assert.deepStrictEqual(state.reportFixedByRule, { 'two-window-rule': 2 });
		}
		assert.strictEqual(restored, 1);
	});

	test('a restore that is overwritten too is repeated', async () => {
		const { first, second, sync } = openTwoWindows();
		await first.store.recordFixes(fix('a'));
		const before = second.globalState.get('be.playerState');
		for (let collision = 0; collision < 2; collision++) {
			await second.globalState.update('be.playerState', before);
			sync();
			assert.strictEqual(first.store.getState().xp, 0);
			await recheckUntil(() => first.store.getState().xp === 10);
		}
	});

	test('saving something else in one window keeps a fix from the other', async () => {
		const { first, second, sync } = openTwoWindows();
		await first.store.recordFixes(fix('a'));
		await second.globalState.update('be.dailyUsage', { suggestionsShown: 1 });
		sync();
		await recheck();
		assert.strictEqual(first.store.getState().xp, 10);
		assert.deepStrictEqual(first.globalState.get('be.dailyUsage'), { suggestionsShown: 1 });
	});

	test('the same fix saved in both windows pays once', async () => {
		const { first, second, sync } = openTwoWindows();
		await first.store.recordFixes(fix('a'));
		await second.store.recordFixes(fix('a'));
		sync();
		await recheck();
		sync();
		assert.strictEqual(first.store.getState().xp, 10);
	});

	test('a mission finished as the other window saves keeps its XP and solution', async () => {
		const { first, second, sync } = openTwoWindows();
		await first.store.completeChallenge('mission', 25, 'my fix');
		await second.store.recordFixes(fix('b'));
		sync();
		await recheck();
		const state = first.store.getState();
		assert.strictEqual(state.xp, 35);
		assert.deepStrictEqual(state.completedChallengeIds, ['mission']);
		assert.strictEqual(state.challengeSolutions?.mission.code, 'my fix');
	});

	test('a custom quest added as the other window saves is kept', async () => {
		const { first, second, sync } = openTwoWindows();
		await first.store.addCustomQuest({ id: 'custom', ruleId: 'two-window-rule', target: 3, label: 'Custom', bonusXP: 5 });
		await second.store.recordFixes(fix('b'));
		sync();
		await recheck();
		const quest = first.store.getState().dailyQuests.find(({ id }) => id === 'custom');
		assert.strictEqual(quest?.progress, 1);
	});

	test('resetting progress right after a fix does not bring the fix back', async () => {
		const { first, sync } = openTwoWindows();
		await first.store.recordFixes(fix('a'));
		await first.store.resetAll();
		sync();
		await recheck();
		assert.strictEqual(first.store.getState().xp, 0);
	});
});
