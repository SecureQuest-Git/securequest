import * as assert from 'assert';
import * as vscode from 'vscode';
import { analyzeDocument } from '../engine/analyzer';
import { getTodayString } from '../gamification/quests';
import { createStateStore } from '../state/store';
import { openFile, removeFolder, replaceText, startExtension, stub, tempFolder, wait } from './activation';

suite('regressions', function () {
	this.timeout(30_000);
	let folder: string;
	let state: Map<string, unknown>;
	let running: ReturnType<typeof startExtension> | undefined;

	setup(() => {
		folder = tempFolder();
		state = new Map();
	});
	teardown(async () => {
		// Let the 500 ms typing timer finish before the diagnostics it writes to are gone.
		await wait(600);
		running?.stop();
		running = undefined;
		await vscode.commands.executeCommand('workbench.action.closeAllEditors');
		removeFolder(folder);
	});

	const shownToday = () => (state.get('be.dailyUsage') as { suggestionsShown: number } | undefined)?.suggestionsShown;
	const xp = () => (state.get('be.playerState') as { xp: number } | undefined)?.xp ?? 0;

	test('reloading the window does not count the same findings against the free limit again', async () => {
		const lines = (count: number) => Array.from({ length: count }, (_, index) => `eval(input${index});\n`).join('');
		const document = await openFile(folder, 'limit.js', lines(5));
		for (let reload = 0; reload < 5; reload += 1) {
			running = startExtension(state);
			await wait(100);
			assert.strictEqual(shownToday(), 5, `after ${reload} reloads`);
			assert.strictEqual(running.shown(document).length, 5, `after ${reload} reloads`);
			running.stop();
		}
		// New findings still count, and the limit still holds.
		await replaceText(document, lines(20));
		await document.save();
		running = startExtension(state);
		await wait(100);
		assert.strictEqual(shownToday(), 15);
		assert.strictEqual(running.shown(document).length, 15);
	});

	test('usage saved by an older version still loads', async () => {
		state.set('be.dailyUsage', { date: getTodayString(), suggestionsShown: 3 });
		await openFile(folder, 'older.js', 'eval(input);\n');
		running = startExtension(state);
		await wait(100);
		assert.strictEqual(shownToday(), 4);
	});

	const ignoreCases: Array<[string, string, string]> = [
		['between JSX tags', 'const a = (\n  <div>\n    <p dangerouslySetInnerHTML={{ __html: x }} />\n  </div>\n);\n', '    {/* securequest-ignore */}'],
		['at the root of a JSX expression', 'const a = (\n  <p dangerouslySetInnerHTML={{ __html: x }} />\n);\n', '  // securequest-ignore'],
		['between JSX attributes', 'const a = (\n  <div>\n    <p\n      dangerouslySetInnerHTML={{ __html: x }}\n    />\n  </div>\n);\n', '      // securequest-ignore'],
	];
	for (const [where, source, comment] of ignoreCases) {
		test(`"Ignore this finding" ${where} inserts a real comment`, async () => {
			const document = await openFile(folder, 'page.jsx', source);
			running = startExtension(state);
			await wait(100);
			const [diagnostic] = running.shown(document);
			const ignore = running.codeActions(document, diagnostic).find((action) => action.title.startsWith('Ignore this finding'));
			assert.ok(ignore?.edit);
			await vscode.workspace.applyEdit(ignore.edit);

			assert.strictEqual(document.lineAt(diagnostic.range.start.line).text, comment);
			const findings = analyzeDocument(document, 'free');
			assert.ok(findings.length > 0 && findings.every((finding) => finding.ignored));
			await document.save();
		});
	}

	test('Scan Current File pays no XP for unsaved edits, and the save still does', async () => {
		const document = await openFile(folder, 'unsaved.js', 'eval(input);\n');
		running = startExtension(state);
		await wait(100);
		await replaceText(document, 'run(input);\n');
		await running.run('be.scanFile');
		await wait(300);
		assert.ok(document.isDirty);
		assert.strictEqual(xp(), 0);

		await document.save();
		await wait(300);
		assert.ok(xp() > 0);
	});

	test('code examples in documents are not findings, and the same code in a source file is', async () => {
		const example = '# Notes\n\n```js\neval(input);\nelement.innerHTML = input;\n```\n';
		const found = async (name: string) => analyzeDocument(await openFile(folder, name, example), 'paid').length;
		for (const name of ['notes.md', 'page.mdx', 'README.MARKDOWN', 'notes.txt', 'guide.rst', 'app.log']) {
			assert.strictEqual(await found(name), 0, name);
		}
		for (const name of ['notes.js', 'notes.md.js', 'page.tsx']) {
			assert.ok(await found(name) > 0, name);
		}
		const untitled = await vscode.workspace.openTextDocument({ language: 'markdown', content: example });
		assert.strictEqual(analyzeDocument(untitled, 'paid').length, 0);
		// Switching a source file's language must not hide its findings.
		const source = await vscode.languages.setTextDocumentLanguage(await openFile(folder, 'app.js', example), 'markdown');
		assert.ok(analyzeDocument(source, 'paid').length > 0);
	});

	test('Reset XP erases progress only after the player confirms', async () => {
		const saved = { xp: 755, level: 3, vulnerabilitiesFixed: 0, fixedByRule: {}, badges: ['first-fix'], dailyQuestsDate: getTodayString(), dailyQuests: [], dailyFixedByRule: {} };
		state.set('be.playerState', saved);
		running = startExtension(state);
		for (const [answer, expected] of [[undefined, 755], ['Reset Progress', 0]] as const) {
			let modal: boolean | undefined;
			const restore = stub(vscode.window, {
				showWarningMessage: async (_message: string, options: vscode.MessageOptions) => { modal = options.modal; return answer; },
			});
			try {
				await running.run('be.resetXP');
			} finally {
				restore();
			}
			assert.strictEqual(modal, true);
			assert.strictEqual(xp(), expected);
		}
	});

	test('a fix with a non-numeric XP value does not wipe saved XP', async () => {
		state.set('be.playerState', { xp: 755, level: 3, vulnerabilitiesFixed: 0, fixedByRule: {}, badges: [], dailyQuestsDate: '', dailyQuests: [], dailyFixedByRule: {} });
		const globalState = {
			get: (key: string, fallback: unknown) => state.get(key) ?? fallback,
			update: async (key: string, value: unknown) => { state.set(key, value); },
		};
		const store = createStateStore({ globalState } as unknown as vscode.ExtensionContext);
		await store.recordFixes([{ ruleId: 'team-token', xp: NaN, key: 'a' }]);
		assert.strictEqual(store.getState().xp, 755);
		assert.strictEqual(store.getState().level, 3);
	});
});
