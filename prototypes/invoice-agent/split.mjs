// Splits site/index.html into small static files (index.html, app.css, app-1..3.js) in dist/,
// for uploading file-by-file. Run after build.mjs: node split.mjs
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { createHash } from 'node:crypto';

const here = new URL('./', import.meta.url);
const html = readFileSync(new URL('site/index.html', here), 'utf8');
const strip = s => s.split('\n').map(l => l.replace(/^\s+/, '')).filter(l => l && !/^\/\*[^]*\*\/$/.test(l) && !l.startsWith('// ')).join('\n') + '\n';

// CSS: the page's own <style> block (the second one; the first is the small reset)
const styles = [...html.matchAll(/<style>([\s\S]*?)<\/style>/g)];
const pageCss = styles[1][1];
// JS: the single inline script, minus the IIFE wrapper
let js = html.match(/<script>\n?\(\(\) => \{\n'use strict';\n([\s\S]*?)\}\)\(\);\n<\/script>/)[1];
const cut1 = js.indexOf('/* ---------------- the checks ---------------- */');
const cut2 = js.indexOf('/* ---------------- actions ---------------- */');
const parts = [js.slice(0, cut1), js.slice(cut1, cut2), js.slice(cut2)];

let page = html.replace(styles[1][0], '<link rel="stylesheet" href="app.css">');
page = page.replace(/<script>\n?\(\(\) => \{[\s\S]*?\}\)\(\);\n<\/script>/, '<script src="app-1.js"></script>\n<script src="app-2.js"></script>\n<script src="app-3.js"></script>');

mkdirSync(new URL('dist/', here), { recursive: true });
const files = { 'index.html': strip(page), 'app.css': strip(pageCss), 'app-1.js': "'use strict';\n" + strip(parts[0]), 'app-2.js': "'use strict';\n" + strip(parts[1]), 'app-3.js': "'use strict';\n" + strip(parts[2]) };
for (const [name, body] of Object.entries(files)) {
  writeFileSync(new URL('dist/' + name, here), body);
  console.log(name.padEnd(11), String(Buffer.byteLength(body)).padStart(7), createHash('sha1').update(body).digest('hex'));
}
