import * as assert from 'assert';
import * as vscode from 'vscode';
import * as edition from '../edition';
import { requirePaid } from '../licensing/gate';
import { LicenseStore } from '../licensing/license';
import { fakeUser, stub } from './activation';

suite('Pro gate', () => {
	let user: ReturnType<typeof fakeUser>;
	let restore: Array<() => void>;
	let paid: boolean;
	const licenseStore = { isPaid: () => paid } as unknown as LicenseStore;

	setup(() => {
		paid = false;
		user = fakeUser();
		// Both builds run this suite, so each test picks the edition it is about.
		restore = [user.restore, stub(edition, { hasPro: true })];
	});
	teardown(() => restore.reverse().forEach((undo) => undo()));

	test('Pro users go straight through', async () => {
		paid = true;
		assert.strictEqual(await requirePaid('Theme packs', licenseStore), true);
		assert.deepStrictEqual(user.messages, []);
	});

	test('free users are told what needs Pro, and dismissing it keeps the feature locked', async () => {
		assert.strictEqual(await requirePaid('Theme packs', licenseStore), false);
		assert.ok(user.saw(/^Theme packs is a SecureQuest Pro feature/));
		assert.deepStrictEqual(user.opened, []);
	});

	test('"Get Pro" opens the purchase page and keeps the feature locked', async () => {
		user.press = 'Get Pro';
		assert.strictEqual(await requirePaid('Theme packs', licenseStore), false);
		assert.deepStrictEqual(user.opened, ['https://securequest.dev/#pricing']);
	});

	test('"Get Pro" never opens a purchase page that is not allowed', async () => {
		restore.push(stub(vscode.workspace, { getConfiguration: () => ({ get: () => 'https://example.com/buy' }) }));
		user.press = 'Get Pro';
		assert.strictEqual(await requirePaid('Theme packs', licenseStore), false);
		assert.deepStrictEqual(user.opened, []);
		assert.ok(user.saw(/Configure securequest\.purchaseUrl/));
	});

	test('"Enter License Key" unlocks the feature only if the key worked', async () => {
		for (const works of [false, true]) {
			user.press = 'Enter License Key';
			user.onCommand = () => { paid = works; };
			assert.strictEqual(await requirePaid('Theme packs', licenseStore), works);
			assert.deepStrictEqual(user.commands.pop(), ['be.enterLicenseKey']);
		}
	});

	test('the open-source build points to the Marketplace, even with a license', async () => {
		restore.push(stub(edition, { hasPro: false }));
		paid = true;
		assert.strictEqual(await requirePaid('Theme packs', licenseStore), false);
		assert.ok(user.saw(/isn't in this open-source build/));
		assert.deepStrictEqual(user.opened, []);

		user.press = 'Open Marketplace';
		assert.strictEqual(await requirePaid('Theme packs', licenseStore), false);
		assert.match(user.opened[0], /^https:\/\/marketplace\.visualstudio\.com\/items\?itemName=SecureQuest\./);
	});
});
