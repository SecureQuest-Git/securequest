import * as vscode from 'vscode';
import type { AnalysisFinding } from './engine/analyzer';
import type { Challenge } from './gamification/challenges';
import type { LicenseStore } from './licensing/license';
import type { Rule } from './rules/types';
import type { StateStore } from './state/store';

/*
 * SecureQuest is open core. Everything outside src/pro is open source. The SecureQuest Pro code lives in
 * src/pro, which is not part of the open-source repository. The Marketplace build includes it; a build
 * from the open-source repository has no src/pro and runs as the free edition.
 *
 * Pro plugs in through two entry points, both loaded only if they exist:
 *   src/pro/content.ts   data the core reads at startup: extra rules, challenge missions, quick fixes
 *   src/pro/features.ts  commands and views, started from activate()
 * Content is loaded separately from features because rules/index.ts reads it while modules are still
 * loading, and the features import rules/index.ts themselves.
 */

export interface QuickFix {
	title: string;
	apply(text: string): string | undefined;
}

export interface ProContent {
	rules: Rule[];
	challenges: Challenge[];
	quickFixes: Record<string, QuickFix>;
	/** Recognises a local test license key. Only consulted in an extension development host. */
	isTestLicenseKey?(key: string): boolean;
}

/** A finding the AI commands act on. Built by the core's code actions, so it lives here. */
export interface FindingTarget {
	ruleId: string;
	uri: vscode.Uri;
	range: vscode.Range;
	message: string;
}

/** What the core gives Pro features to work with. */
export interface ProHost {
	context: vscode.ExtensionContext;
	licenseStore: LicenseStore;
	stateStore: StateStore;
	/** Scans a document with every rule, Pro and team rules included. */
	analyzeAll(document: vscode.TextDocument): Promise<AnalysisFinding[]>;
	refreshViews(): void;
}

export interface TeamRuleScan {
	findings: AnalysisFinding[];
	/** Rule ID to a signature of its settings, so editing a team rule doesn't count as fixing its findings. */
	signatures: Map<string, string>;
}

/** What Pro features give back to the core. */
export interface ProFeatures {
	disposables: vscode.Disposable[];
	scanTeamRules(document: vscode.TextDocument): Promise<TeamRuleScan>;
	/** Called after each scan while the professional view is on. */
	documentAnalyzed(document: vscode.TextDocument, findings: AnalysisFinding[]): void;
	refresh(): void;
}

export interface ProFeaturesModule {
	activateProFeatures(host: ProHost): ProFeatures;
}

/** Commands contributed in package.json that only Pro registers. The free edition answers them with a note. */
export const PRO_ONLY_COMMANDS = [
	'be.explainFinding',
	'be.suggestRewrite',
	'be.exportWorkspaceReport',
	'be.refreshDashboard',
	'be.exportDashboard',
] as const;

function loadOptional<T>(modulePath: string): T | undefined {
	try {
		return require(modulePath) as T;
	} catch (error) {
		// Only a missing Pro module means "free edition". Any other error is a real bug and must surface.
		const code = (error as { code?: string }).code;
		const message = error instanceof Error ? error.message : '';
		if (code === 'MODULE_NOT_FOUND' && message.includes(modulePath.replace(/^\.\//, ''))) {
			return undefined;
		}
		throw error;
	}
}

const content = loadOptional<{ proContent: ProContent }>('./pro/content')?.proContent;

/** True in the Marketplace build, false in a build of the open-source repository. */
export const hasPro = content !== undefined;

export const proContent: ProContent = content ?? { rules: [], challenges: [], quickFixes: {} };

export function loadProFeatures(): ProFeaturesModule | undefined {
	return hasPro ? loadOptional<ProFeaturesModule>('./pro/features') : undefined;
}
