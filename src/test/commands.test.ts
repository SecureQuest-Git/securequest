import * as assert from 'assert';
import * as vscode from 'vscode';
import { getTodayString } from '../gamification/quests';
import { fakeUser, openFile, removeFolder, replaceText, startExtension, stub, tempFolder, wait } from './activation';

/** Commands and messages that work the same with and without the Pro module. */
suite('commands', function () {
	this.timeout(30_000);
	let folder: string;
	let state: Map<string, unknown>;
	let user: ReturnType<typeof fakeUser>;
	let running: ReturnType<typeof startExtension> | undefined;
	let restore: Array<() => void>;

	setup(() => {
		folder = tempFolder();
		state = new Map();
		user = fakeUser();
		restore = [user.restore];
	});
	teardown(async () => {
		// Let the 500 ms typing timer finish before the diagnostics it writes to are gone.
		await wait(600);
		running?.stop();
		running = undefined;
		restore.reverse().forEach((undo) => undo());
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		removeFolder(folder);
	});

	const tier = () => (state.get('be.license') as { tier: string } | undefined)?.tier ?? 'free';
	const gumroadReplies = (reply: () => Promise<Response>) => { restore.push(stub(globalThis, { fetch: reply })); };
	const validKey = async () => new Response(JSON.stringify({ success: true, purchase: {} }));

	test('a valid license key is trimmed, saved and turns Pro on', async () => {
		gumroadReplies(validKey);
		running = startExtension(state);
		user.replies = ['  KEY-1234  '];
		await running.run('be.enterLicenseKey');
		assert.strictEqual(tier(), 'paid');
		assert.strictEqual((state.get('be.license') as { licenseKey: string }).licenseKey, 'KEY-1234');
		assert.ok(user.saw(/SecureQuest Pro activated|License key accepted/));
	});

	test('a rejected key, an unreachable server and a cancelled prompt each leave Pro off', async () => {
		running = startExtension(state);
		gumroadReplies(async () => new Response('{}', { status: 404 }));
		user.replies = ['WRONG'];
		await running.run('be.enterLicenseKey');
		assert.ok(user.saw(/wasn't recognized/));

		gumroadReplies(async () => { throw new Error('offline'); });
		user.replies = ['KEY'];
		await running.run('be.enterLicenseKey');
		assert.ok(user.saw(/Couldn't reach the license server/));

		const shown = user.messages.length;
		user.replies = [undefined];
		await running.run('be.enterLicenseKey');
		assert.strictEqual(user.messages.length, shown);
		assert.strictEqual(tier(), 'free');
	});

	test('a disabled key says so and points to support', async () => {
		running = startExtension(state);
		gumroadReplies(async () => new Response('{"success":false,"message":"This license key has been disabled."}', { status: 404 }));
		user.replies = ['KEY'];
		await running.run('be.enterLicenseKey');
		assert.ok(user.saw(/has been disabled.*support@securequest\.dev/));
		assert.ok(!user.saw(/wasn't recognized/));
		assert.strictEqual(tier(), 'free');
	});

	test('removing the license key needs confirmation', async () => {
		state.set('be.license', { tier: 'paid', licenseKey: 'KEY', lastVerifiedAt: Date.now() });
		running = startExtension(state);
		await running.run('be.removeLicenseKey');
		assert.strictEqual(tier(), 'paid');

		user.press = 'Remove License Key';
		await running.run('be.removeLicenseKey');
		assert.deepStrictEqual(state.get('be.license'), { tier: 'free' });
		assert.ok(user.saw(/^License key removed/));
	});

	test('an activation link asks first, and shows only the end of the key', async () => {
		let checks = 0;
		gumroadReplies(async () => { checks += 1; return validKey(); });
		running = startExtension(state);
		await running.openUri('vscode://SecureQuest.securequest-vscode/activate?key=SECRET-KEY-9876');
		assert.ok(user.saw(/ending in 9876/));
		assert.ok(!user.saw(/SECRET/));
		assert.strictEqual(checks, 0);

		user.press = 'Activate';
		await running.openUri('vscode://SecureQuest.securequest-vscode/activate?key=SECRET-KEY-9876');
		assert.strictEqual(checks, 1);
		assert.strictEqual(tier(), 'paid');
	});

	test('other links, and activation links without a key, do nothing', async () => {
		running = startExtension(state);
		for (const link of ['other?key=KEY', 'activate', 'activate?key=%20']) {
			await running.openUri(`vscode://SecureQuest.securequest-vscode/${link}`);
		}
		assert.ok(!user.saw(/Activate/));
	});

	test('a license that has ended turns Pro off at startup and says so', async () => {
		gumroadReplies(async () => new Response('{}', { status: 404 }));
		state.set('be.license', { tier: 'paid', licenseKey: 'ENDED', lastVerifiedAt: 0 });
		user.press = 'Enter License Key';
		running = startExtension(state);
		await wait(100);
		assert.strictEqual(tier(), 'free');
		assert.ok(user.saw(/Pro is no longer active/));
		assert.ok(user.commands.some(([command]) => command === 'be.enterLicenseKey'));
	});

	test('Upgrade opens the purchase page, unless the configured one is not allowed', async () => {
		running = startExtension(state);
		await running.run('be.upgrade');
		assert.deepStrictEqual(user.opened, ['https://securequest.dev/#pricing']);

		restore.push(stub(vscode.workspace, { getConfiguration: () => ({ get: () => 'javascript:alert(1)' }) }));
		await running.run('be.upgrade');
		assert.strictEqual(user.opened.length, 1);
		assert.ok(user.saw(/Configure securequest\.purchaseUrl/));
	});

	test('free users see every finding from the free rules, with no daily limit', async () => {
		const document = await openFile(folder, 'many.js', Array.from({ length: 40 }, (_, index) => `eval(input${index});\n`).join(''));
		running = startExtension(state);
		await wait(100);
		assert.strictEqual(running.shown(document).length, 40);
		assert.ok(!user.saw(/limit reached/i));
	});

	test('fixing issues pays at most the daily limit, and says when it is reached', async () => {
		state.set('be.playerState', { xp: 295, level: 1, vulnerabilitiesFixed: 0, fixedByRule: {}, badges: [], dailyQuestsDate: getTodayString(), dailyQuests: [], dailyFixedByRule: {}, dailyFixXP: 300 });
		const document = await openFile(folder, 'capped.js', 'eval(a);\nrun();\n');
		running = startExtension(state);
		await wait(100);
		await replaceText(document, 'run();\n');
		await document.save();
		await wait(300);
		assert.strictEqual((state.get('be.playerState') as { xp: number }).xp, 295);
		assert.ok(user.saw(/reached today's limit of 300 XP/));
	});

	test('emptying a file is not a fix, and the message says why', async () => {
		const document = await openFile(folder, 'emptied.js', 'eval(a);\n');
		running = startExtension(state);
		await wait(100);
		await replaceText(document, '');
		await document.save();
		await wait(300);
		assert.strictEqual((state.get('be.playerState') as { xp?: number } | undefined)?.xp ?? 0, 0);
		assert.ok(user.saw(/^No XP: emptying a file/));
	});

	test('Scan Current File without an open file says so', async () => {
		running = startExtension(state);
		restore.push(stubActiveEditor(undefined));
		await running.run('be.scanFile');
		assert.ok(user.saw(/No active file to scan/));
	});

	test('Bug Buddies can be turned off and on again', async () => {
		running = startExtension(state);
		for (const enabled of [false, true]) {
			await running.run('be.togglePets');
			assert.strictEqual(state.get('be.petsEnabled'), enabled);
		}
	});

	test('reviewing missions before finishing one explains what to do', async () => {
		running = startExtension(state);
		await running.run('be.reviewChallenge');
		assert.ok(user.saw(/Finish a challenge mission first/));
	});

	test('turning off AI data sharing forgets every provider', async () => {
		state.set('be.aiConsent', ['copilot', 'other']);
		running = startExtension(state);
		await running.run('be.revokeAiConsent');
		assert.strictEqual(state.has('be.aiConsent'), false);
		assert.ok(user.saw(/AI data sharing is off/));
	});
});

function stubActiveEditor(editor: vscode.TextEditor | undefined): () => void {
	const original = Object.getOwnPropertyDescriptor(vscode.window, 'activeTextEditor');
	Object.defineProperty(vscode.window, 'activeTextEditor', { configurable: true, get: () => editor });
	return () => { if (original) { Object.defineProperty(vscode.window, 'activeTextEditor', original); } };
}
