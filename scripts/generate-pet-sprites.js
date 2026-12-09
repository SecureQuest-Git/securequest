// Writes the pet sprites in media/pets from the art in src/ui/petSprites.ts.
// Run `npm run pets:sprites` (it compiles first) after changing the art, and commit the SVGs.
const fs = require('fs');
const path = require('path');
const { DECORATION_KEYS, decorationFrame, pets, petSprite, petSpriteFile } = require('../out/ui/petSprites');

const root = path.join(__dirname, '..');
for (const pet of pets) {
	for (const key of DECORATION_KEYS) {
		const { frame, facingLeft } = decorationFrame(key);
		const file = path.join(root, ...petSpriteFile(pet.id, key));
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, petSprite(pet, frame, facingLeft).svg + '\n');
	}
}
console.log(`Wrote ${pets.length * DECORATION_KEYS.length} sprites to media/pets.`);
