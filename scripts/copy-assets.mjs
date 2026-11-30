// n8n reads a node's codex file from `<node file>.json` next to the compiled
// JavaScript, so the source codex file has to travel into dist/.
import { copyFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const assets = [
	['nodes/Pinin/Pinin.node.json', 'dist/nodes/Pinin/Pinin.node.json'],
	['nodes/Pinin/pinin.svg', 'dist/nodes/Pinin/pinin.svg'],
	['nodes/Pinin/pinin.dark.svg', 'dist/nodes/Pinin/pinin.dark.svg'],
	['credentials/pinin.svg', 'dist/credentials/pinin.svg'],
	['credentials/pinin.dark.svg', 'dist/credentials/pinin.dark.svg'],
];

for (const [from, to] of assets) {
	const target = join(root, to);
	mkdirSync(dirname(target), { recursive: true });
	copyFileSync(join(root, from), target);
	console.log(`copied ${from} -> ${to}`);
}
