import * as vscode from 'vscode';
import { analyzeDocument } from '../engine/analyzer';
import { WORKSPACE_SCAN_GLOB } from '../engine/fileKinds';

/** A developer tool for spotting slow files and false positives. Only registered in an extension development host. */
export function registerDevScan(): vscode.Disposable {
	return vscode.commands.registerCommand('be.devScanWorkspace', async () => {
		const output = vscode.window.createOutputChannel('SecureQuest dev scan');
		output.show();
		const files = await vscode.workspace.findFiles(
			WORKSPACE_SCAN_GLOB,
			'**/{node_modules,dist,build,out,.next,coverage}/**',
			500
		);
		const perRule = new Map<string, number>();
		for (const uri of files) {
			const document = await vscode.workspace.openTextDocument(uri);
			if (document.getText().length > 200_000) {
				continue;
			}
			const start = performance.now();
			const findings = analyzeDocument(document, 'paid');
			const elapsed = performance.now() - start;
			if (elapsed > 100) {
				output.appendLine(`SLOW ${Math.round(elapsed)}ms ${uri.fsPath}`);
			}
			for (const finding of findings) {
				const ruleId = String(finding.diagnostic.code);
				const sampled = perRule.get(ruleId) ?? 0;
				if (sampled >= 20) {
					continue;
				}
				perRule.set(ruleId, sampled + 1);
				const snippet = document.getText(finding.diagnostic.range).slice(0, 80).replace(/\s+/g, ' ');
				output.appendLine(`${ruleId}\t${uri.fsPath}:${finding.diagnostic.range.start.line + 1}\t${snippet}`);
			}
		}
		output.appendLine('--- totals (sampled, up to 20 findings per rule across the workspace) ---');
		for (const [ruleId, count] of perRule) {
			output.appendLine(`${ruleId}: ${count}`);
		}
	});
}
