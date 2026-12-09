import * as assert from 'assert';
import { DEFAULT_PURCHASE_URL, getPurchaseUrl, normalizePurchaseUrl } from '../licensing/license';

suite('upgrade link', () => {
	test('upgrade buttons open securequest.dev by default', () => {
		assert.strictEqual(getPurchaseUrl(), 'https://securequest.dev/#pricing');
		assert.strictEqual(DEFAULT_PURCHASE_URL, 'https://securequest.dev/#pricing');
	});

	const allowed: Array<[string, string]> = [
		['https://securequest.dev/#pricing', 'https://securequest.dev/#pricing'],
		['https://www.securequest.dev/', 'https://www.securequest.dev/'],
		['http://localhost:4173/#pricing', 'http://localhost:4173/#pricing'],
		['http://127.0.0.1:4173/', 'http://127.0.0.1:4173/'],
		['https://pixelsec.gumroad.com/l/snrub', 'https://pixelsec.gumroad.com/l/snrub'],
		['  https://gumroad.com/l/x  ', 'https://gumroad.com/l/x'],
	];
	for (const [input, expected] of allowed) {
		test('allows ' + input.trim(), () => assert.strictEqual(normalizePurchaseUrl(input), expected));
	}

	const blocked = [
		'',
		'not a url',
		'http://pixelsec.gumroad.com/l/snrub',
		'https://evil.example/',
		'https://gumroad.com.evil.example/',
		'https://evilgumroad.com/',
		'http://securequest.dev/',
		'https://securequest.dev.evil.example/',
		'https://evil.securequest.dev/',
		'http://localhost.evil.example/',
		'http://localhost@evil.example/',
		'http://user:pass@localhost/',
		'file:///C:/Windows/System32/calc.exe',
		'javascript:alert(1)',
	];
	for (const input of blocked) {
		test('blocks ' + (input || 'an empty value'), () => assert.strictEqual(normalizePurchaseUrl(input), undefined));
	}
});
