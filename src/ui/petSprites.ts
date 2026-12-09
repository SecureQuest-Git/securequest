// Pet art and sprite rendering. Kept free of the vscode API so scripts/generate-pet-sprites.js
// can write the shipped SVGs in media/pets. Run `npm run pets:sprites` after changing the art.

const PIXEL = 2;

export type DecorationKey = 'right0' | 'right1' | 'left0' | 'left1' | 'sleep';
export const DECORATION_KEYS: DecorationKey[] = ['right0', 'right1', 'left0', 'left1', 'sleep'];

export interface PetModel {
	id: string;
	name: string;
	proOnly: boolean;
	/** b body, w light patch, e eye, p nose or cheek, d dark detail. Outline is added automatically. */
	palette: Record<'o' | 'b' | 'w' | 'e' | 'p' | 'd', string>;
	/** Facing right, 12 columns wide. */
	body: string[];
	legs: [string, string];
}

export const pets: PetModel[] = [
	{
		id: 'cat',
		name: 'Byte the Cat',
		proOnly: false,
		palette: { o: '#1a1020', b: '#f4a259', w: '#fff1d6', e: '#1a1020', p: '#ff8fab', d: '#c46b2a' },
		body: [
			'........b..b',
			'........bbbb',
			'b.......bebe',
			'b.......bbpb',
			'.bbbbbbbbbb.',
			'.bdbbdbbbb..',
			'.bbwwwwwbb..',
		],
		legs: ['.b.b...b.b..', '..b.b...b.b.'],
	},
	{
		id: 'dog',
		name: 'Patch the Pup',
		proOnly: true,
		palette: { o: '#1c120c', b: '#c8925a', w: '#f6e3c5', e: '#1c120c', p: '#1c120c', d: '#7a4a24' },
		body: [
			'........bbb.',
			'.......dbebp',
			'b......dbbbb',
			'b......dbbw.',
			'.bbbbbbbbbb.',
			'.bbbdddbbb..',
			'.bwwwwwwbb..',
		],
		legs: ['.b.b...b.b..', '..b.b...b.b.'],
	},
	{
		id: 'bunny',
		name: 'Hopper the Bunny',
		proOnly: true,
		palette: { o: '#2a2433', b: '#f2f0f7', w: '#ffffff', e: '#2a2433', p: '#ff8fab', d: '#c9c3d9' },
		body: [
			'.........b.b',
			'.........p.p',
			'........bbbb',
			'w.......bbeb',
			'ww.bbbbbbbbp',
			'..bbbbbbbbb.',
			'..bdbbbbbb..',
		],
		legs: ['..b.b..b.b..', '...b.b..b.b.'],
	},
	{
		id: 'frog',
		name: 'Ribbit the Frog',
		proOnly: true,
		palette: { o: '#0e2010', b: '#5cc95c', w: '#d8f5a2', e: '#0e2010', p: '#ff6b6b', d: '#2f8f3a' },
		body: [
			'......ww.ww.',
			'......we.we.',
			'...bbbbbbbbb',
			'..bbbbbbbbbb',
			'..bdbbbbpppb',
			'.bbbdbbbbbb.',
			'.bbwwwwwwbb.',
		],
		legs: ['.bb.....bb..', 'bb.......bb.'],
	},
	{
		id: 'ghost',
		name: 'Boo the Ghost',
		proOnly: true,
		palette: { o: '#241a3a', b: '#e9e4ff', w: '#ffffff', e: '#241a3a', p: '#ff9ecd', d: '#b9b0e6' },
		body: [
			'....bbbb....',
			'...bwwbbb...',
			'..bwbbbbbb..',
			'..bbbebbeb..',
			'..bbpbbbpb..',
			'..bbbbddbb..',
			'..bbbbbbbb..',
		],
		legs: ['..b.bb.bb.b.', '..bb.bb.bb..'],
	},
];

export function getPet(petId: string | undefined, isPaid: boolean): PetModel {
	if (!isPaid) {
		return pets[0];
	}
	return pets.find((pet) => pet.id === petId) ?? pets[0];
}

export type Frame = 'walk0' | 'walk1' | 'sleep';

export interface SpriteSize {
	width: number;
	height: number;
}

export function petSprite(pet: PetModel, frame: Frame, facingLeft = false): { svg: string; size: SpriteSize } {
	const sleeping = frame === 'sleep';
	let rows = sleeping
		// Lying down: no legs, eyes shut, and the body sinks one row.
		? ['.'.repeat(12), ...pet.body.map((row) => row.replace(/e/g, 'o'))]
		: [...pet.body, pet.legs[frame === 'walk0' ? 0 : 1]];
	if (facingLeft) {
		rows = rows.map((row) => [...row].reverse().join(''));
	}
	// One empty cell of padding on every side leaves room for the outline.
	const zzzColumns = sleeping ? 5 : 0;
	const width = 12 + 2 + zzzColumns;
	const height = rows.length + 2;
	const filled = (x: number, y: number) => {
		const row = rows[y - 1];
		return row !== undefined && x >= 1 && x <= 12 && row[x - 1] !== undefined && row[x - 1] !== '.';
	};
	const rects: string[] = [];
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < 14; x++) {
			let color: string | undefined;
			if (filled(x, y)) {
				const key = rows[y - 1][x - 1] as keyof PetModel['palette'];
				color = pet.palette[key] ?? pet.palette.b;
			} else if (filled(x - 1, y) || filled(x + 1, y) || filled(x, y - 1) || filled(x, y + 1)) {
				color = pet.palette.o;
			}
			if (color) {
				rects.push(`<rect x="${x}" y="${y}" width="1" height="1" fill="${color}"/>`);
			}
		}
	}
	let extra = '';
	if (sleeping) {
		// A small and a big "z" that fade in and out in turn.
		const z = (x: number, y: number, s: number) => {
			const cells = s === 3
				? [[0, 0], [1, 0], [2, 0], [1, 1], [0, 2], [1, 2], [2, 2]]
				: [[0, 0], [1, 0], [2, 0], [3, 0], [2, 1], [1, 2], [0, 3], [1, 3], [2, 3], [3, 3]];
			return cells.map(([dx, dy]) => `<rect x="${x + dx}" y="${y + dy}" width="1" height="1"/>`).join('');
		};
		const zColor = pet.palette.d;
		extra = `<g fill="${zColor}">${z(14, 5, 3)}<animate attributeName="opacity" values="1;0.2;1" dur="2.4s" repeatCount="indefinite"/></g>`
			+ `<g fill="${zColor}">${z(15, 0, 4)}<animate attributeName="opacity" values="0.2;1;0.2" dur="2.4s" repeatCount="indefinite"/></g>`;
	}
	const size = { width: width * PIXEL, height: height * PIXEL };
	const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${size.width}" height="${size.height}" shape-rendering="crispEdges">${rects.join('')}${extra}</svg>`;
	return { svg, size };
}

/** Where the shipped sprite for a pet and decoration frame lives, relative to the extension root. */
export function petSpriteFile(petId: string, key: DecorationKey): string[] {
	return ['media', 'pets', `${petId}-${key}.svg`];
}

export function decorationFrame(key: DecorationKey): { frame: Frame; facingLeft: boolean } {
	return { frame: key === 'sleep' ? 'sleep' : key.endsWith('0') ? 'walk0' : 'walk1', facingLeft: key.startsWith('left') };
}

/** For the sidebar preview, which renders inside a webview. */
export function petPreviewDataUri(pet: PetModel): string {
	return `data:image/svg+xml;base64,${Buffer.from(petSprite(pet, 'walk0').svg).toString('base64')}`;
}
