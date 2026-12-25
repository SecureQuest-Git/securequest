import * as assert from 'assert';
import * as vscode from 'vscode';
import { createLicenseStore, GUMROAD_PRODUCT_ID, isPurchaseActive, OFFLINE_GRACE_MS } from '../licensing/license';

const now = Date.parse('2026-10-15T00:00:00Z');
const DAY_MS = 24 * 60 * 60 * 1000;
const basePurchase = {
	refunded: false,
	disputed: false,
	dispute_won: false,
	chargebacked: false,
	subscription_ended_at: null,
	subscription_cancelled_at: null,
	subscription_failed_at: null,
};
const purchase = (overrides: Record<string, unknown>) => ({
	success: true,
	purchase: { ...basePurchase, ...overrides },
});

function paidContext(licenseKey: string, lastVerifiedAt: number): vscode.ExtensionContext {
	const storage = new Map<string, unknown>([['be.license', { tier: 'paid', licenseKey, lastVerifiedAt }]]);
	return {
		extensionMode: vscode.ExtensionMode.Production,
		globalState: {
			get: <T>(key: string, fallback: T): T => (storage.has(key) ? storage.get(key) as T : fallback),
			update: async (key: string, value: unknown) => { storage.set(key, value); },
		},
	} as unknown as vscode.ExtensionContext;
}

async function withFetch(fake: typeof fetch, run: () => Promise<void>): Promise<void> {
	const originalFetch = globalThis.fetch;
	globalThis.fetch = fake;
	try {
		await run();
	} finally {
		globalThis.fetch = originalFetch;
	}
}

suite('license: Gumroad membership state', function () {
	this.timeout(15_000);

	const cases: Array<[string, unknown, boolean]> = [
		['active membership', purchase({}), true],
		['verification failure', { success: false, message: 'not found' }, false],
		['refunded purchase', purchase({ refunded: true }), false],
		['refunded purchase with an empty subscription id', purchase({ refunded: true, subscription_id: '' }), false],
		['restarted membership whose first charge was refunded', purchase({ refunded: true, subscription_id: 'sub' }), true],
		['refunded membership that was cancelled', purchase({ refunded: true, subscription_id: 'sub', subscription_cancelled_at: '2026-10-14T00:00:00Z' }), false],
		['refunded membership that ended', purchase({ refunded: true, subscription_id: 'sub', subscription_ended_at: '2026-10-14T00:00:00Z' }), false],
		['chargebacked membership', purchase({ chargebacked: true, subscription_id: 'sub' }), false],
		['disputed membership', purchase({ disputed: true, subscription_id: 'sub' }), false],
		['chargebacked purchase', purchase({ chargebacked: true }), false],
		['open or lost dispute', purchase({ disputed: true }), false],
		['won dispute', purchase({ disputed: true, dispute_won: true }), true],
		['cancelled but paid through future date', purchase({ subscription_cancelled_at: '2026-11-01T00:00:00Z' }), true],
		['cancellation end date in the past', purchase({ subscription_cancelled_at: '2026-10-01T00:00:00Z' }), false],
		['membership ended in the past', purchase({ subscription_ended_at: '2026-09-30T00:00:00Z' }), false],
		['renewal failed in the past', purchase({ subscription_failed_at: '2026-10-10T00:00:00Z' }), false],
		['unparseable membership timestamp does not revoke access', purchase({ subscription_ended_at: 'unknown' }), true],
	];

	for (const [name, data, expected] of cases) {
		test(name, () => assert.strictEqual(isPurchaseActive(data, now), expected));
	}

	test('removing a license deletes the saved key', async () => {
		const context = paidContext('existing-key', now);
		const store = createLicenseStore(context);
		await store.deactivate();
		assert.strictEqual(store.isPaid(), false);
		assert.ok(!JSON.stringify(context.globalState.get('be.license')).includes('existing-key'));
	});

	test('verifies keys against the SecureQuest product, not a configurable one', async () => {
		let sentProductId: string | null = null;
		await withFetch(async (_url, init) => {
			sentProductId = new URLSearchParams(String(init?.body)).get('product_id');
			return new Response(JSON.stringify(purchase({})), { status: 200 });
		}, async () => {
			const store = createLicenseStore(paidContext('existing-key', 0));
			assert.strictEqual(await store.activate('new-key'), 'ok');
		});
		assert.strictEqual(sentProductId, GUMROAD_PRODUCT_ID);
		assert.strictEqual(vscode.workspace.getConfiguration('securequest').inspect('gumroadProductId')?.defaultValue, undefined);
	});

	test('preserves a verified Pro entitlement during a short Gumroad outage', async () => {
		await withFetch(async () => { throw new Error('offline'); }, async () => {
			const store = createLicenseStore(paidContext('existing-key', Date.now() - 2 * DAY_MS));
			assert.strictEqual(await store.refreshIfStale(), false);
			assert.strictEqual(store.isPaid(), true);
			assert.strictEqual(store.getTier(), 'paid');
		});
	});

	test('downgrades once Gumroad has been unreachable for more than seven days', async () => {
		await withFetch(async () => { throw new Error('blocked'); }, async () => {
			const store = createLicenseStore(paidContext('existing-key', Date.now() - OFFLINE_GRACE_MS - DAY_MS));
			assert.strictEqual(await store.refreshIfStale(), true);
			assert.strictEqual(store.isPaid(), false);
			assert.strictEqual(store.getTier(), 'free');
		});
	});

	test('tells a disabled key apart from an unknown one, and downgrades for both', async () => {
		const replies: Array<[string, string]> = [
			['{"success":false,"message":"This license key has been disabled."}', 'disabled'],
			['{"success":false,"message":"That license does not exist for the provided product."}', 'invalid'],
			['<html>not JSON</html>', 'invalid'],
		];
		for (const [body, expected] of replies) {
			await withFetch(async () => new Response(body, { status: 404 }), async () => {
				const store = createLicenseStore(paidContext('existing-key', 0));
				assert.strictEqual(await store.activate('some-key'), expected);
				assert.strictEqual(await store.refreshIfStale(), true);
				assert.strictEqual(store.isPaid(), false);
			});
		}
	});

	test('downgrades when Gumroad reports an inactive purchase', async () => {
		await withFetch(async () => new Response('{"success":false}', { status: 200 }), async () => {
			const store = createLicenseStore(paidContext('expired-key', 0));
			assert.strictEqual(await store.refreshIfStale(), true);
			assert.strictEqual(store.isPaid(), false);
			assert.strictEqual(store.getTier(), 'free');
		});
	});
});
