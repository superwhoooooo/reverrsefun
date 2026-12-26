// Bundles index.html + style.css + scoring.js + game.js into one standalone file:
// dist/index.html. Usage: npm run build
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

const css = read('style.css');
const scoring = read('scoring.js').replace(/^export (?=(const|function) )/gm, '');
const game = read('game.js').replace(/^import .* from '\.\/scoring\.js';\n/m, '');
if (/^\s*(import|export) /m.test(scoring + game)) throw new Error('Unhandled import/export left in bundle');

const html = read('index.html')
  .replace('<link rel="stylesheet" href="style.css">', () => `<style>\n${css}</style>`)
  .replace(
    '<script type="module" src="game.js"></script>',
    () => `<script type="module">\n${scoring}\n${game}</script>`,
  );

fs.mkdirSync(path.join(root, 'dist'), { recursive: true });
fs.writeFileSync(path.join(root, 'dist', 'index.html'), html);
console.log(`Wrote dist/index.html (${(html.length / 1024).toFixed(1)} KB)`);
