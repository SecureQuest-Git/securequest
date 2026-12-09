import * as vscode from 'vscode';
import { decorationFrame, DECORATION_KEYS, DecorationKey, getPet, PetModel, pets, petSprite, petSpriteFile } from './petSprites';

export { getPet, petPreviewDataUri, pets, petSprite } from './petSprites';
export type { PetModel } from './petSprites';

export const PET_STATE_KEY = 'be.pet';
export const PETS_ENABLED_STATE_KEY = 'be.petsEnabled';

/** Diagnostic sources that count as unsafe code: the built-in rules and team rules. */
const UNSAFE_SOURCES = new Set(['be', 'be-team']);
const MAX_WALKERS_PER_EDITOR = 5;
const TICK_MS = 280;
/** The pet is about four characters wide, so it stops this far before the end of the flagged code. */
const PET_WIDTH_CHARS = 4;

interface Walker {
	key: string;
	line: number;
	start: number;
	/** How many characters the pet can walk before turning around. */
	span: number;
	offset: number;
	direction: 1 | -1;
}

/**
 * Bug Buddies: pixel pets that walk back and forth over unsafe code and sleep at the bottom of the editor when
 * the file is clean. They are editor decorations positioned out of the text flow, so code never shifts.
 */
export class PetController implements vscode.Disposable {
	private decorationTypes: Map<DecorationKey, vscode.TextEditorDecorationType> | undefined;
	private decorationsPetId: string | undefined;
	private readonly highlightType = vscode.window.createTextEditorDecorationType({
		backgroundColor: 'rgba(255, 82, 82, 0.12)',
		border: '1px dashed rgba(255, 82, 82, 0.75)',
		overviewRulerColor: 'rgba(255, 82, 82, 0.8)',
		overviewRulerLane: vscode.OverviewRulerLane.Center,
	});
	private readonly walkers = new Map<vscode.TextEditor, Walker[]>();
	private readonly disposables: vscode.Disposable[] = [];
	private timer: ReturnType<typeof setInterval> | undefined;
	private frame: 0 | 1 = 0;
	private disposed = false;

	constructor(
		private readonly context: vscode.ExtensionContext,
		private readonly isPaid: () => boolean,
		/** Pets stay away while this returns true, such as in the professional view. */
		private readonly isSuppressed: () => boolean = () => false
	) {
		this.disposables.push(
			vscode.languages.onDidChangeDiagnostics((event) => {
				const changed = new Set(event.uris.map((uri) => uri.toString()));
				for (const editor of vscode.window.visibleTextEditors) {
					if (changed.has(editor.document.uri.toString())) {
						this.updateEditor(editor);
					}
				}
			}),
			vscode.window.onDidChangeVisibleTextEditors(() => this.refresh()),
			vscode.window.onDidChangeTextEditorVisibleRanges((event) => this.updateEditor(event.textEditor)),
			vscode.window.onDidChangeTextEditorOptions((event) => this.updateEditor(event.textEditor))
		);
		this.refresh();
	}

	isEnabled(): boolean {
		return this.context.globalState.get<boolean>(PETS_ENABLED_STATE_KEY, true);
	}

	currentPet(): PetModel {
		return getPet(this.context.globalState.get<string>(PET_STATE_KEY, pets[0].id), this.isPaid());
	}

	/** Re-reads the on/off switch, the chosen pet and the tier, then redraws every editor. */
	refresh(): void {
		if (this.disposed) {
			return;
		}
		const pet = this.currentPet();
		if (this.decorationsPetId !== pet.id) {
			this.loadDecorations(pet);
		}
		const visible = new Set(vscode.window.visibleTextEditors);
		for (const editor of [...this.walkers.keys()]) {
			if (!visible.has(editor)) {
				this.walkers.delete(editor);
			}
		}
		for (const editor of visible) {
			this.updateEditor(editor);
		}
	}

	dispose(): void {
		this.disposed = true;
		this.stopTimer();
		this.disposeDecorations();
		this.highlightType.dispose();
		this.disposables.forEach((disposable) => disposable.dispose());
	}

	private loadDecorations(pet: PetModel): void {
		// The sprites ship inside the extension. Editor decorations can only load images from file: URIs
		// under allowed roots such as the extension folder; globalStorageUri uses the vscode-userdata:
		// scheme, which the editor cannot load as a CSS image, so nothing would be drawn.
		this.disposeDecorations();
		this.decorationTypes = new Map(DECORATION_KEYS.map((key) => {
			const { frame, facingLeft } = decorationFrame(key);
			const { size } = petSprite(pet, frame, facingLeft);
			const uri = vscode.Uri.joinPath(this.context.extensionUri, ...petSpriteFile(pet.id, key));
			const placement = key === 'sleep'
				// Curled up just past the end of the bottom line, so it covers no code.
				? 'top: -2px; margin-left: 3ch;'
				// Standing on top of the flagged line, as if walking along it.
				: `top: -${size.height - 6}px;`;
			const attachment: vscode.ThemableDecorationAttachmentRenderOptions = {
				contentIconPath: uri,
				width: `${size.width}px`,
				height: `${size.height}px`,
				// Absolute positioning keeps the sprite out of the text flow, so the code under it never moves.
				textDecoration: `none; position: absolute; ${placement} z-index: 1; pointer-events: none; image-rendering: pixelated;`,
			};
			return [key, vscode.window.createTextEditorDecorationType(
				key === 'sleep' ? { after: attachment } : { before: attachment, rangeBehavior: vscode.DecorationRangeBehavior.ClosedClosed }
			)];
		}));
		this.decorationsPetId = pet.id;
	}

	private disposeDecorations(): void {
		this.decorationTypes?.forEach((type) => type.dispose());
		this.decorationTypes = undefined;
	}

	private isPetEditor(editor: vscode.TextEditor): boolean {
		return ['file', 'untitled'].includes(editor.document.uri.scheme);
	}

	private updateEditor(editor: vscode.TextEditor): void {
		if (!this.decorationTypes || this.disposed) {
			return;
		}
		if (!this.isEnabled() || this.isSuppressed() || !this.isPetEditor(editor)) {
			this.walkers.delete(editor);
			this.clear(editor);
			this.syncTimer();
			return;
		}
		const walkers = this.collectWalkers(editor);
		if (walkers.length > 0) {
			this.walkers.set(editor, walkers);
		} else {
			this.walkers.delete(editor);
		}
		this.render(editor);
		this.syncTimer();
	}

	private collectWalkers(editor: vscode.TextEditor): Walker[] {
		const document = editor.document;
		const previous = new Map((this.walkers.get(editor) ?? []).map((walker) => [walker.key, walker]));
		const isVisible = (line: number) => editor.visibleRanges.some((range) => range.start.line <= line && line <= range.end.line);
		const unsafe = vscode.languages.getDiagnostics(document.uri)
			.filter((diagnostic) => diagnostic.source !== undefined && UNSAFE_SOURCES.has(diagnostic.source))
			.filter((diagnostic) => diagnostic.range.start.line < document.lineCount)
			// Pets go where you can see them first.
			.sort((a, b) => Number(isVisible(b.range.start.line)) - Number(isVisible(a.range.start.line)) || a.range.start.compareTo(b.range.start));
		const walkers: Walker[] = [];
		const usedLines = new Set<number>();
		for (const diagnostic of unsafe) {
			if (walkers.length >= MAX_WALKERS_PER_EDITOR) {
				break;
			}
			const line = diagnostic.range.start.line;
			// One pet per line, or they would stand on each other.
			if (usedLines.has(line)) {
				continue;
			}
			usedLines.add(line);
			const lineLength = document.lineAt(line).text.length;
			const start = Math.min(diagnostic.range.start.character, lineLength);
			const end = diagnostic.range.end.line === line ? Math.min(diagnostic.range.end.character, lineLength) : lineLength;
			const span = Math.max(0, end - start - PET_WIDTH_CHARS);
			const key = `${line}:${start}:${end}`;
			const before = previous.get(key);
			walkers.push({
				key,
				line,
				start,
				span,
				offset: Math.min(before?.offset ?? 0, span),
				direction: before?.direction ?? 1,
			});
		}
		return walkers;
	}

	private render(editor: vscode.TextEditor): void {
		const types = this.decorationTypes;
		if (!types) {
			return;
		}
		const walkers = this.walkers.get(editor) ?? [];
		const ranges: Record<DecorationKey, vscode.Range[]> = { right0: [], right1: [], left0: [], left1: [], sleep: [] };
		if (walkers.length > 0) {
			for (const walker of walkers) {
				const position = new vscode.Position(walker.line, walker.start + walker.offset);
				ranges[`${walker.direction === 1 ? 'right' : 'left'}${this.frame}` as DecorationKey].push(new vscode.Range(position, position));
			}
			const unsafeRanges = vscode.languages.getDiagnostics(editor.document.uri)
				.filter((diagnostic) => diagnostic.source !== undefined && UNSAFE_SOURCES.has(diagnostic.source))
				.map((diagnostic) => diagnostic.range);
			editor.setDecorations(this.highlightType, unsafeRanges);
		} else {
			editor.setDecorations(this.highlightType, []);
			const bed = this.bedLine(editor);
			if (bed !== undefined) {
				const end = editor.document.lineAt(bed).range.end;
				ranges.sleep.push(new vscode.Range(end, end));
			}
		}
		for (const key of DECORATION_KEYS) {
			editor.setDecorations(types.get(key)!, ranges[key]);
		}
	}

	/** The last line fully on screen, which is the bottom of the editor. */
	private bedLine(editor: vscode.TextEditor): number | undefined {
		const last = editor.visibleRanges[editor.visibleRanges.length - 1];
		if (!last) {
			return undefined;
		}
		// The very last visible line is often cut off by the bottom edge.
		const line = last.end.line > last.start.line && last.end.line < editor.document.lineCount - 1 ? last.end.line - 1 : last.end.line;
		return Math.min(line, editor.document.lineCount - 1);
	}

	private clear(editor: vscode.TextEditor): void {
		editor.setDecorations(this.highlightType, []);
		this.decorationTypes?.forEach((type) => editor.setDecorations(type, []));
	}

	private tick(): void {
		this.frame = this.frame === 0 ? 1 : 0;
		for (const [editor, walkers] of this.walkers) {
			for (const walker of walkers) {
				if (walker.span === 0) {
					// Too little code to walk along: shuffle in place and look around now and then.
					if (Math.random() < 0.15) {
						walker.direction = walker.direction === 1 ? -1 : 1;
					}
					continue;
				}
				const next = walker.offset + walker.direction;
				if (next < 0 || next > walker.span) {
					walker.direction = walker.direction === 1 ? -1 : 1;
				} else {
					walker.offset = next;
				}
			}
			this.render(editor);
		}
	}

	private syncTimer(): void {
		if (this.walkers.size > 0 && !this.timer) {
			this.timer = setInterval(() => this.tick(), TICK_MS);
		} else if (this.walkers.size === 0) {
			this.stopTimer();
		}
	}

	private stopTimer(): void {
		if (this.timer) {
			clearInterval(this.timer);
			this.timer = undefined;
		}
	}
}
