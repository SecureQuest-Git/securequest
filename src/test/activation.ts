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
	let uriHandler: vscode.UriHandler | undefined;
	const disposable = { dispose: () => undefined };
	const restore = [
		stub(vscode.commands, { registerCommand: (id: string, handler: Handler) => { commands.set(id, handler); return disposable; } }),
		stub(vscode.window, { registerWebviewViewProvider: () => disposable, registerUriHandler: (handler: vscode.UriHandler) => { uriHandler = handler; return disposable; } }),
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
			// Saved state is JSON, so it makes the same round trip here. Saving undefined removes the key.
			update: async (key: string, value: unknown) => {
				if (value === undefined) {
					state.delete(key);
				} else {
					state.set(key, JSON.parse(JSON.stringify(value)));
				}
			},
		},
	};
	try {
		activate(context as unknown as vscode.ExtensionContext);
	} finally {
		restore.forEach((undo) => undo());
	}
	return {
		run: async (command: string, ...args: unknown[]) => {
			const handler = commands.get(command);
			if (!handler) {
				throw new Error(`${command} is not registered`);
			}
			return handler(...args);
		},
		openUri: async (uri: string) => uriHandler?.handleUri(vscode.Uri.parse(uri)),
		shown: (document: vscode.TextDocument) => shown.get(document.uri.toString()) ?? [],
		codeActions: (document: vscode.TextDocument, diagnostic: vscode.Diagnostic) => codeActions?.provideCodeActions(
			document, diagnostic.range, { diagnostics: [diagnostic] } as unknown as vscode.CodeActionContext, new vscode.CancellationTokenSource().token
		) as vscode.CodeAction[],
		stop: () => context.subscriptions.forEach((subscription) => subscription.dispose()),
	};
}

/**
 * Answers VS Code's dialogs and records what was shown, opened and run, so a test can act as the user. Commands
 * are recorded, not run. Call restore() when done. VS Code's own copy of the extension uses the same dialogs, so
 * tests look for the message they expect rather than counting messages.
 */
export function fakeUser() {
	const user = {
		messages: [] as string[],
		/** The modal dialogs' extra text. */
		details: [] as string[],
		opened: [] as string[],
		commands: [] as unknown[][],
		/** The button to press on the next message that has it. */
		press: undefined as string | undefined,
		/** Replies to input boxes and pickers, in order. A picker's reply is the label of the item. */
		replies: [] as Array<string | undefined>,
		saw: (pattern: RegExp) => user.messages.some((message) => pattern.test(message)),
		onCommand: undefined as ((command: string) => unknown) | undefined,
		restore: () => undoAll.forEach((undo) => undo()),
	};
	const show = async (message: string, ...rest: unknown[]) => {
		user.messages.push(message);
		const detail = (rest[0] as vscode.MessageOptions | undefined)?.detail;
		if (detail) {
			user.details.push(detail);
		}
		if (user.press === undefined || !rest.includes(user.press)) {
			return undefined;
		}
		const pressed = user.press;
		user.press = undefined;
		return pressed;
	};
	const undoAll = [
		stub(vscode.window, {
			showInformationMessage: show,
			showWarningMessage: show,
			showErrorMessage: show,
			showInputBox: async (options?: vscode.InputBoxOptions) => {
				const reply = user.replies.shift();
				const problem = reply === undefined ? undefined : await options?.validateInput?.(reply);
				if (problem) {
					throw new Error(`The input box rejected "${reply}"`);
				}
				return reply;
			},
			showQuickPick: async (items: vscode.QuickPickItem[]) => {
				const reply = user.replies.shift();
				return items.find((item) => item.label === reply);
			},
		}),
		stub(vscode.env, { openExternal: async (uri: vscode.Uri) => { user.opened.push(uri.toString(true)); return true; } }),
		stub(vscode.commands, {
			executeCommand: async (command: string, ...args: unknown[]) => {
				user.commands.push([command, ...args]);
				return user.onCommand?.(command);
			},
		}),
	];
	return user;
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
