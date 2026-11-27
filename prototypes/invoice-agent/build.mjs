// Wraps index.html (written as a page fragment) into a full HTML document in site/,
// so any static host such as Vercel can serve it. Run: node build.mjs
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';

const here = new URL('./', import.meta.url);
const page = readFileSync(new URL('index.html', here), 'utf8');
const cut = page.indexOf('</style>') + '</style>'.length;
const headPart = page.slice(0, cut);
const bodyPart = page.slice(cut);

const desc = 'Prototype of an AI agent that reads supplier invoices from email, checks totals, VAT and duplicates, books clean ones and puts unclear ones on an approval list.';
const icon = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 36 36'%3E%3Crect width='36' height='36' rx='9' fill='%230b6e62'/%3E%3Cpath d='M11 8.5h10l5 5V27a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 10 27V10a1.5 1.5 0 0 1 1-1.5z' fill='white'/%3E%3Cpath d='m14 19.5 3 3 6-6.5' fill='none' stroke='%230b6e62' stroke-width='2.4' stroke-linecap='round' stroke-linejoin='round'/%3E%3C/svg%3E";

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<meta name="description" content="${desc}">
<meta property="og:title" content="Invoice Agent prototype">
<meta property="og:description" content="${desc}">
<link rel="icon" href="${icon}">
<style>:root{color-scheme:light;padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)}body{margin:0;font:14px system-ui,sans-serif}img{max-width:100%}[hidden]{display:none!important}</style>
${headPart}
</head>
<body>
${bodyPart.trim()}
</body>
</html>
`;

mkdirSync(new URL('site/', here), { recursive: true });
writeFileSync(new URL('site/index.html', here), html);
console.log('Wrote site/index.html');
