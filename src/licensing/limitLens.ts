import * as vscode from 'vscode';

export function limitMessage(hidden: number): string {
	return `${hidden} more ${hidden === 1 ? 'issue' : 'issues'}, limit reached. Resets tomorrow, or get Pro.`;
}

/** Shows a clickable line at the top of a file when the free daily limit is hiding findings in it. */
export function createLimitLens(isPaid: () => boolean) {
	const hiddenByDocument = new Map<string, number>();
	const changed = new vscode.EventEmitter<void>();

	return {
		onDidChangeCodeLenses: changed.event,
		provideCodeLenses(document: vscode.TextDocument): vscode.CodeLens[] {
			const hidden = hiddenByDocument.get(document.uri.toString()) ?? 0;
			if (hidden === 0 || isPaid()) {
				return [];
			}
			return [new vscode.CodeLens(new vscode.Range(0, 0, 0, 0), {
				title: limitMessage(hidden),
				tooltip: 'See SecureQuest Pro',
				command: 'be.upgrade',
			})];
		},
		setHidden(uri: vscode.Uri, hidden: number): void {
			const key = uri.toString();
			if ((hiddenByDocument.get(key) ?? 0) === hidden) {
				return;
			}
			hiddenByDocument.set(key, hidden);
			changed.fire();
		},
		dispose(): void {
			changed.dispose();
		},
	};
}
