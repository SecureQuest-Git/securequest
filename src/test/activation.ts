import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { activate } from '../extension';

type Handler = (...args: unknown[]) => unknown;

/** Replaces members of a VS Code API object, and returns a function that puts the originals back. */
export function stub(target: object, members: Record<string, unknown>): () => void {
	const api = target as Record<string, unknown>;
	const originals = Object.keys(members).map((name) => [name, api[name]] as const);
	Object.assign(api, members);
	return () => originals.forEach(([name, original]) => { api[name] = original; });
}

/**
 * Runs the real activate() against saved state the test controls. VS Code already runs a copy of the
 * extension, so registrations that would clash are captured. Calling this again with the same state is what
 * reloading the window does.
 */
export function startExtension(state: Map<string, unknown>) {
	const commands = new Map<string, Handler>();
	const shown = new Map<string, vscode.Diagnostic[]>();
	let codeActions: vscode.CodeActionProvider | undefined;
	const disposable = { dispose: () => undefined };
	const restore = [
		stub(vscode.commands, { registerCommand: (id: string, handler: Handler) => { commands.set(id, handler); return disposable; } }),
		stub(vscode.window, { registerWebviewViewProvider: () => disposable, registerUriHandler: () => disposable }),
		stub(vscode.languages, {
			createDiagnosticCollection: (name: string) => ({
				...disposable,
				set: (uri: vscode.Uri, diagnostics: vscode.Diagnostic[]) => { if (name === 'be') { shown.set(uri.toString(), diagnostics); } },
			}),
			registerCodeActionsProvider: (_selector: unknown, provider: vscode.CodeActionProvider) => { codeActions = provider; return disposable; },
		}),
	];
	const context = {
		subscriptions: [] as vscode.Disposable[],
		extensionUri: vscode.Uri.file(path.resolve(__dirname, '../..')),
		extensionMode: vscode.ExtensionMode.Production,
		globalState: {
			get: (key: string, fallback: unknown) => state.has(key) ? state.get(key) : fallback,
			// Saved state is JSON, so it makes the same round trip here.
			update: async (key: string, value: unknown) => { state.set(key, JSON.parse(JSON.stringify(value))); },
		},
	};
	try {
		activate(context as unknown as vscode.ExtensionContext);
	} finally {
		restore.forEach((undo) => undo());
	}
	return {
		run: (command: string) => commands.get(command)?.(),
		shown: (document: vscode.TextDocument) => shown.get(document.uri.toString()) ?? [],
		codeActions: (document: vscode.TextDocument, diagnostic: vscode.Diagnostic) => codeActions?.provideCodeActions(
			document, diagnostic.range, { diagnostics: [diagnostic] } as unknown as vscode.CodeActionContext, new vscode.CancellationTokenSource().token
		) as vscode.CodeAction[],
		stop: () => context.subscriptions.forEach((subscription) => subscription.dispose()),
	};
}

export function tempFolder(): string {
	return fs.mkdtempSync(path.join(os.tmpdir(), 'securequest-test-'));
}

export function removeFolder(folder: string): void {
	try {
		fs.rmSync(folder, { recursive: true, force: true });
	} catch {
		// Windows can keep a file that was just open locked for a while, and the system clears its temp folder.
	}
}

export async function openFile(folder: string, name: string, text: string): Promise<vscode.TextDocument> {
	const file = path.join(folder, name);
	fs.mkdirSync(path.dirname(file), { recursive: true });
	fs.writeFileSync(file, text);
	const document = await vscode.workspace.openTextDocument(file);
	await vscode.window.showTextDocument(document);
	return document;
}

export async function replaceText(document: vscode.TextDocument, text: string): Promise<void> {
	const edit = new vscode.WorkspaceEdit();
	edit.replace(document.uri, new vscode.Range(0, 0, document.lineCount, 0), text);
	await vscode.workspace.applyEdit(edit);
}

export const wait = (milliseconds: number) => new Promise((resolve) => setTimeout(resolve, milliseconds));
