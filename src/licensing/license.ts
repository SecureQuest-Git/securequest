import * as vscode from 'vscode';
import { proContent } from '../edition';

const LICENSE_STATE_KEY = 'be.license';
const GUMROAD_VERIFY_URL = 'https://api.gumroad.com/v2/licenses/verify';
/**
 * Fixed in code on purpose: product IDs are public, and a configurable one would let anyone verify keys
 * from a Gumroad product of their own.
 */
export const GUMROAD_PRODUCT_ID = 'p6-kAm1w9auJhMip-j6RTw==';
const REVALIDATE_AFTER_MS = 24 * 60 * 60 * 1000;
export const OFFLINE_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

export type Tier = 'free' | 'paid';
export interface LicenseState {
	tier: Tier;
	licenseKey?: string;
	lastVerifiedAt?: number;
}

type VerifyResult = 'valid' | 'invalid' | 'disabled' | 'unreachable';
const DEFAULT_LICENSE: LicenseState = { tier: 'free' };

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null;
}

export function isPurchaseActive(data: unknown, now: number = Date.now()): boolean {
	if (!isRecord(data) || data.success !== true) {
		return false;
	}
	const purchase = isRecord(data.purchase) ? data.purchase : {};
	// A restarted membership keeps the key of its first charge, so that charge being refunded says nothing about
	// whether it is paid for now. Gumroad disables the key on that refund, and only a paid restart enables it again.
	const isMembership = typeof purchase.subscription_id === 'string' && purchase.subscription_id !== '';
	if ((purchase.refunded === true && !isMembership) || purchase.chargebacked === true) {
		return false;
	}
	if (purchase.disputed === true && purchase.dispute_won !== true) {
		return false;
	}

	const hasEnded = (timestamp: unknown): boolean =>
		typeof timestamp === 'string' && Number.isFinite(Date.parse(timestamp)) && Date.parse(timestamp) <= now;
	return !(
		hasEnded(purchase.subscription_ended_at) ||
		hasEnded(purchase.subscription_cancelled_at) ||
		hasEnded(purchase.subscription_failed_at)
	);
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const SITE_HOSTS = new Set(['securequest.dev', 'www.securequest.dev']);
export const DEFAULT_PURCHASE_URL = 'https://securequest.dev/#pricing';

/** The URL is opened in the browser, so only Gumroad, the SecureQuest site and this machine are allowed. */
export function normalizePurchaseUrl(configured: string): string | undefined {
	if (!configured.trim()) {
		return undefined;
	}
	try {
		const url = new URL(configured.trim());
		const isGumroad = url.protocol === 'https:' && (url.hostname === 'gumroad.com' || url.hostname.endsWith('.gumroad.com'));
		const isSite = url.protocol === 'https:' && SITE_HOSTS.has(url.hostname);
		const isLoopback = (url.protocol === 'http:' || url.protocol === 'https:') && LOOPBACK_HOSTS.has(url.hostname);
		return (isGumroad || isSite || isLoopback) && !url.username && !url.password ? url.toString() : undefined;
	} catch {
		return undefined;
	}
}

export function getPurchaseUrl(): string | undefined {
	return normalizePurchaseUrl(vscode.workspace.getConfiguration('securequest').get<string>('purchaseUrl', DEFAULT_PURCHASE_URL));
}

/** Gumroad answers 404 for unknown and disabled keys alike, so only its message tells them apart. */
async function isDisabledKey(response: Response): Promise<boolean> {
	try {
		const data: unknown = await response.json();
		return isRecord(data) && typeof data.message === 'string' && /\bdisabled\b/i.test(data.message);
	} catch {
		return false;
	}
}

async function verifyWithGumroad(key: string): Promise<VerifyResult> {
	try {
		const body = new URLSearchParams({
			product_id: GUMROAD_PRODUCT_ID,
			license_key: key,
			increment_uses_count: 'false',
		});
		const response = await fetch(GUMROAD_VERIFY_URL, {
			method: 'POST',
			body,
			signal: AbortSignal.timeout(8000),
		});
		if (response.status === 404) {
			return await isDisabledKey(response) ? 'disabled' : 'invalid';
		}
		if (!response.ok) {
			return 'unreachable';
		}
		return isPurchaseActive(await response.json()) ? 'valid' : 'invalid';
	} catch {
		return 'unreachable';
	}
}

export function createLicenseStore(context: vscode.ExtensionContext) {
	const isDevelopment = context.extensionMode === vscode.ExtensionMode.Development;
	// Test keys exist only in the Pro module, and only count in an extension development host.
	const isTestKey = (key: string) => isDevelopment && (proContent.isTestLicenseKey?.(key) ?? false);

	function readLicense(): LicenseState {
		return context.globalState.get<LicenseState>(LICENSE_STATE_KEY, DEFAULT_LICENSE);
	}

	function writeLicense(state: LicenseState): Thenable<void> {
		return context.globalState.update(LICENSE_STATE_KEY, state);
	}

	return {
		getTier(): Tier {
			return readLicense().tier;
		},
		isPaid(): boolean {
			return readLicense().tier === 'paid';
		},
		async activate(key: string): Promise<'ok' | Exclude<VerifyResult, 'valid'>> {
			const normalizedKey = key.trim();
			if (isTestKey(normalizedKey)) {
				await writeLicense({ tier: 'paid', licenseKey: normalizedKey, lastVerifiedAt: Date.now() });
				return 'ok';
			}
			const result = await verifyWithGumroad(normalizedKey);
			if (result !== 'valid') {
				return result;
			}
			await writeLicense({ tier: 'paid', licenseKey: normalizedKey, lastVerifiedAt: Date.now() });
			return 'ok';
		},
		async refreshIfStale(): Promise<boolean> {
			const state = readLicense();
			if (state.tier !== 'paid') {
				return false;
			}
			if (!state.licenseKey) {
				await writeLicense(DEFAULT_LICENSE);
				return true;
			}
			if (isTestKey(state.licenseKey)) {
				return false;
			}

			const lastVerifiedAt = state.lastVerifiedAt ?? 0;
			if (Date.now() - lastVerifiedAt < REVALIDATE_AFTER_MS) {
				return false;
			}
			const result = await verifyWithGumroad(state.licenseKey);
			if (result === 'valid') {
				await writeLicense({ ...state, lastVerifiedAt: Date.now() });
				return false;
			}
			if (result === 'invalid' || result === 'disabled') {
				await writeLicense(DEFAULT_LICENSE);
				return true;
			}

			// Keep a verified license active through short outages so a paying user isn't locked out, but not
			// forever: blocking the verification API would otherwise keep a refunded license active.
			if (Date.now() - lastVerifiedAt > OFFLINE_GRACE_MS) {
				await writeLicense(DEFAULT_LICENSE);
				return true;
			}
			return false;
		},
		async deactivate(): Promise<void> {
			await writeLicense(DEFAULT_LICENSE);
		},
	};
}

export type LicenseStore = ReturnType<typeof createLicenseStore>;
