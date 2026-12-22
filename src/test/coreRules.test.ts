import * as assert from 'assert';
import * as vscode from 'vscode';
import { hasPro, PRO_ONLY_COMMANDS, proContent } from '../edition';
import { analyzeDocument } from '../engine/analyzer';
import { canonicalize } from '../engine/canonicalize';
import { coreRules, rules } from '../rules';
import { ruleLabels } from '../rules/labels';

/*
 * Tests for the open-source core: the five free rules and the edition loader. They pass with or without the
 * Pro module (src/pro), so they run in the open-source repository and in the Marketplace build.
 */

const open = (content: string) => vscode.workspace.openTextDocument({ language: 'javascript', content });
const count = async (source: string, ruleId: string) =>
	analyzeDocument(await open(source), 'paid').filter((finding) => finding.diagnostic.code === ruleId && !finding.ignored).length;

const detectionCases: Array<[string, string, number]> = [
	['hardcoded-secret', 'const apiKey = "abcdef1234567890";', 1],
	['hardcoded-secret', 'const apiKey = process.env.API_KEY;', 0],
	['hardcoded-secret', 'const token = "short";', 0],
	['hardcoded-secret', "const password = 'hunter2hunter2';", 1],
	['hardcoded-secret', 'const config = { cookieSecret: "session_cookie_secret_key_here" };', 1],
	['hardcoded-secret', 'const config = { cryptoKey: "a_secure_key_for_crypto_here" };', 1],
	['hardcoded-secret', "const DB_PASSWORD = 'pr0d-Pa55w0rd!';", 1],
	['hardcoded-secret', "const password = 'correct horse battery';", 1],
	['hardcoded-secret', "const ROUTE_RESET_PASSWORD = '/reset-password';", 0],
	['hardcoded-secret', "const FORGOT_PASSWORD = 'forgot_password';", 0],
	['hardcoded-secret', "const form = { csrfToken: '{{csrftoken}}' };", 0],
	['hardcoded-secret', "const tokenEnvVar = 'GITHUB_TOKEN';", 0],
	['hardcoded-secret', "const labels = { passwordHint: 'Enter your password' };", 0],
	['hardcoded-secret', "const primaryKey = 'user_id_column';", 0],
	['hardcoded-secret', "db.query(`SELECT * FROM Users WHERE password = '${hash(req.body.password)}'`);", 0],
	['unsafe-regex', 'const re = /(a+)+$/;', 1],
	['unsafe-regex', 'const re = /a+$/;', 0],
	['unsafe-regex', 'const re = new RegExp("(a|a)*b");', 1],
	['unsafe-regex', 'const half = total / 2 / 3;', 0],
	['unsafe-regex', 'const slug = /^[a-z]+(-[a-z]+)*$/;', 0],
	['unsafe-regex', 'const host = /^[a-z0-9]+(?:\\.[a-z0-9]+)*$/i;', 0],
	['unsafe-regex', 'const list = /^\\d+(,\\s*\\d+)*$/;', 0],
	['unsafe-regex', 'const re = /^(-[a-z-]+)*$/;', 1],
	['unsafe-regex', 'const re = /^(-.+)*$/;', 1],
	['unsafe-regex', 'const re = /^(a\\w+)*$/;', 1],
	['unsafe-regex', 'const re = /^([a-z]+-?)*$/;', 1],
	['insecure-crypto', "crypto.createHash('md5')", 1],
	['insecure-crypto', "crypto.createHash( 'SHA1' )", 1],
	['insecure-crypto', 'crypto.createHash("sha256")', 0],
	['dangerous-eval', 'eval(userInput);', 1],
	['dangerous-eval', 'evaluate(x);', 0],
	['dangerous-eval', 'setTimeout("go()", 10);', 1],
	['dangerous-eval', 'setTimeout(() => go(), 10);', 0],
	// Only fixed strings: nothing from outside can reach the code.
	['dangerous-eval', 'const f = new Function("return 1");', 0],
	['xss-sink', 'el.innerHTML = userInput;', 1],
	['xss-sink', "el.innerHTML = '';", 0],
	['xss-sink', "if (el.innerHTML === 'x') {}", 0],
	['xss-sink', "el.innerHTML = '<b>fixed</b>'; ", 0],
	['xss-sink', 'document.write(userInput);', 1],
	['xss-sink', 'document.writeln(userInput);', 1],
	['xss-sink', "const docs = 'Avoid document.write() in new code';", 0],
	['dangerous-eval', 'eval(input);', 1],
	['dangerous-eval', 'const fn = new Function(body);', 1],
	['dangerous-eval', "const dynamicImport = new Function('specifier', 'return import(specifier)');", 0],
	['dangerous-eval', "const fn = new Function('a', body);", 1],
	['dangerous-eval', "const fn = new Function('a', 'return ' + body);", 1],
	['dangerous-eval', "eval('1 + 1');", 0],
	['dangerous-eval', "eval('x' + input);", 1],
	['dangerous-eval', "const meta = { description: 'Disallow the use of `eval()`' };", 0],
	['dangerous-eval', "throw new Error('eval( ) is not supported here');", 0],
	['xss-sink', 'el.textContent = userInput;', 0],
	// Split so secret scanners (such as GitHub push protection) don't mistake this fake key for a real one.
	['hardcoded-secret', "const client = new Stripe('sk_" + "live_abcdefghijklmnopqrstuvwx');", 1],
	['hardcoded-secret', "s3.config({ accessKeyId: 'AKIAIOSFODNN7EXAMPLE' });", 1],
	['hardcoded-secret', "const gh = 'ghp_abcdefghijklmnopqrstuvwxyz0123456789';", 1],
	['hardcoded-secret', 'const githubToken = "ghp_abcdefghijklmnopqrstuvwxyz0123456789";', 1],
	['hardcoded-secret', "const key = '-----BEGIN PRIVATE KEY-----\\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQC';", 1],
	['hardcoded-secret', "if (pem.startsWith('-----BEGIN PRIVATE KEY-----')) {}", 0],
	['hardcoded-secret', "const prefix = 'sk_live_';", 0],
];

/** Each line is a workaround for code the rule flags: the risky behaviour is unchanged, so it must stay flagged. */
const workarounds: Array<[string, string]> = [
	['dangerous-eval', 'eval/* nope */(input);'],
	['dangerous-eval', 'eval // nope\n(input);'],
	['dangerous-eval', '\\u0065val(input);'],
	['dangerous-eval', "window['eval'](input);"],
	['dangerous-eval', "window['ev' + 'al'](input);"],
	['dangerous-eval', '(0, eval)(input);'],
	['dangerous-eval', '(eval)(input);'],
	['dangerous-eval', 'const run = eval;\nrun(input);'],
	['dangerous-eval', 'Function(body)();'],
	['dangerous-eval', 'const F = Function;\nnew F(body);'],
	['dangerous-eval', 'const code = "go()";\nsetTimeout(code, 10);'],
	['insecure-crypto', 'crypto.createHash(`md5`);'],
	['insecure-crypto', "crypto.createHash('md' + '5');"],
	['insecure-crypto', "crypto.createHash('\\x6d\\x645');"],
	['insecure-crypto', "const algorithm = 'md5';\ncrypto.createHash(algorithm);"],
	['insecure-crypto', "const hash = crypto.createHash;\nhash('md5');"],
	['insecure-crypto', "const { createHash: hash } = require('crypto');\nhash('sha1');"],
	['insecure-crypto', "import { createHash as hash } from 'crypto';\nhash('sha1');"],
	['xss-sink', "el['innerHTML'] = input;"],
	['xss-sink', "el['inner' + 'HTML'] = input;"],
	['xss-sink', "const prop = 'innerHTML';\nel[prop] = input;"],
	['xss-sink', 'el.innerHTML/* x */= input;'],
	['xss-sink', "el.insertAdjacentHTML('beforeend', input);"],
	['xss-sink', 'const doc = document;\ndoc.write(input);'],
	['hardcoded-secret', 'const password = "hunter2" + "hunter2";'],
	['hardcoded-secret', "const config = { 'password': 'hunter2hunter2' };"],
	['hardcoded-secret', "config['apiKey'] = 'abcdef1234567890';"],
	['unsafe-regex', 'const re = RegExp("(a+)+$");'],
	['unsafe-regex', 'const re = new RegExp("(a+)" + "+$");'],
	['unsafe-regex', 'const re = /(a+){2,}$/;'],
];

/** Real fixes and ordinary code, which the normalized scan must not start flagging. */
const genuineCode: Array<[string, string]> = [
	['dangerous-eval', 'setTimeout(run, 10);'],
	['dangerous-eval', 'const f = function (a) { return a; };'],
	['dangerous-eval', 'const run = evaluate;\nrun(input);'],
	['insecure-crypto', "const algorithm = 'sha256';\ncrypto.createHash(algorithm);"],
	['insecure-crypto', "crypto.createHash('sha' + '256');"],
	['xss-sink', "el['textContent'] = input;"],
	['xss-sink', "const prop = 'textContent';\nel[prop] = input;"],
	['xss-sink', "const x = ['innerHTML'];"],
	['hardcoded-secret', 'const message = "password" + " required";'],
	['hardcoded-secret', "const label = isAdmin ? 'password' : 'not a password here';"],
	['hardcoded-secret', 'const password = process.env.PASSWORD;'],
	['unsafe-regex', 'const half = total / 2 / 3;'],
	['unsafe-regex', 'const re = RegExp("^[a-z]+$");'],
	['dangerous-eval', 'var s = "object";\nfunction f() { s = next; }\nsetTimeout(s, 0);'],
	['dangerous-eval', 'var run = eval;\nrun = safeRun;\nrun(input);'],
];

suite('core rules', function () {
	this.timeout(15_000);

	for (const [ruleId, source, expected] of detectionCases) {
		test(`${ruleId}: ${source}`, async () => {
			const rule = coreRules.find((candidate) => candidate.id === ruleId);
			assert.ok(rule, `unknown core rule ${ruleId}`);
			assert.strictEqual(rule.detect?.(await open(source)).length, expected);
		});
	}

	test('every core rule has positive and negative coverage, guidance and a label', () => {
		for (const rule of coreRules) {
			const covered = new Set(detectionCases.filter(([ruleId]) => ruleId === rule.id).map(([, , expected]) => expected === 0 ? 'negative' : 'positive'));
			assert.deepStrictEqual([...covered].sort(), ['negative', 'positive'], `${rule.id} should have positive and negative cases`);
			assert.ok(rule.xpReward > 0);
			assert.ok(rule.explanation, `${rule.id} needs an explanation`);
			assert.ok(ruleLabels[rule.id], `${rule.id} needs a label`);
		}
	});

	test('the core rules are exactly the free tier', () => {
		assert.deepStrictEqual(coreRules.map((rule) => rule.id).sort(), ['dangerous-eval', 'hardcoded-secret', 'insecure-crypto', 'unsafe-regex', 'xss-sink']);
		assert.ok(coreRules.every((rule) => rule.tier === 'free'));
		assert.deepStrictEqual(rules.filter((rule) => rule.tier === 'free'), coreRules);
	});

	for (const [ruleId, source] of workarounds) {
		test(`workaround stays flagged, ${ruleId}: ${source.replace(/\n/g, ' \\n ')}`, async () => {
			assert.strictEqual(await count(source, ruleId), 1);
		});
	}

	for (const [ruleId, source] of genuineCode) {
		test(`genuine code is not flagged, ${ruleId}: ${source.replace(/\n/g, ' \\n ')}`, async () => {
			assert.strictEqual(await count(source, ruleId), 0);
		});
	}
});

suite('edition', () => {
	test('the Pro module adds rules only after the core rules, and only paid ones', () => {
		assert.deepStrictEqual(rules.slice(0, coreRules.length), coreRules);
		assert.strictEqual(rules.length, coreRules.length + proContent.rules.length);
		assert.ok(proContent.rules.every((rule) => rule.tier === 'paid'));
	});

	test('activates and answers every command in package.json, with or without the Pro module', async function () {
		this.timeout(30_000);
		const extension = vscode.extensions.all.find((entry) => entry.packageJSON.displayName === 'SecureQuest');
		assert.ok(extension, 'SecureQuest should be present in the extension host.');
		await extension.activate();
		assert.strictEqual(extension.isActive, true);
		const registered = new Set(await vscode.commands.getCommands(true));
		const contributed = (extension.packageJSON.contributes?.commands ?? []) as Array<{ command: string }>;
		const devOnly = new Set(['be.devScanWorkspace']);
		for (const { command } of contributed) {
			if (!devOnly.has(command)) {
				assert.ok(registered.has(command), `${command} is in package.json but not registered`);
			}
		}
		for (const command of PRO_ONLY_COMMANDS) {
			assert.ok(registered.has(command), `${command} needs a handler in every build`);
		}
	});

	test('a build without the Pro module has no Pro content', function () {
		if (hasPro) {
			this.skip();
		}
		assert.deepStrictEqual(proContent, { rules: [], challenges: [], quickFixes: {} });
	});
});

suite('scanner speed on crafted files', () => {
	// Each input is about 200,000 characters. Before the fix, time grew with the square of the length, and
	// these took from several seconds to minutes. Now they take a few hundred milliseconds at most.
	const repeated = (prefix: string, unit: string) => prefix + unit.repeat(Math.ceil(200_000 / unit.length));
	const cases: Array<[string, string]> = [
		['escaped quotes that never close', repeated("require('child_process').exec(", '\\"')],
		['a quote that never closes', repeated('x = ', "'a")],
		['templates that never close', repeated('', 'const a = `\n')],
		['block comments that never close', repeated('', '/*\n')],
		['a concatenation with an unclosed string', repeated('', "'a' + \"")],
	];
	for (const [name, source] of cases) {
		test(`canonicalize and the free rules stay fast on ${name}`, () => {
			const started = performance.now();
			canonicalize(source);
			for (const rule of coreRules) {
				rule.scan(source);
			}
			const elapsed = Math.round(performance.now() - started);
			assert.ok(elapsed < 1_500, `took ${elapsed}ms`);
		});
	}

	test('an unclosed string only stops rewriting on its own line', () => {
		assert.strictEqual(canonicalize("x = 'abc\nwindow['ev' + 'al'](y);").text, "x = 'abc\nwindow.eval(y);");
	});
});
