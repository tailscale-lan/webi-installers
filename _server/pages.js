'use strict';

let Crypto = require('node:crypto');

let Pages = module.exports;

let STYLE = `
:root { color-scheme: light dark; --fg: #1c2328; --dim: #5b6770; --bg: #fff;
  --panel: #f2f5f6; --line: #d9e0e3; --link: #0b6e57; }
@media (prefers-color-scheme: dark) { :root { --fg: #e4e9ec; --dim: #98a5ad;
  --bg: #14191c; --panel: #1e2529; --line: #323c42; --link: #5fd0b0; } }
* { box-sizing: border-box; }
body { margin: 0 auto; max-width: 52rem; padding: 1.5rem 1rem 4rem;
  font: 16px/1.6 system-ui, sans-serif; color: var(--fg); background: var(--bg); }
a { color: var(--link); }
h1, h2, h3 { line-height: 1.25; }
pre, code { font-family: ui-monospace, Menlo, Consolas, monospace; font-size: .9em; }
code { background: var(--panel); padding: .1em .3em; border-radius: 4px; }
pre { background: var(--panel); border: 1px solid var(--line); border-radius: 6px;
  padding: .75rem 1rem; overflow-x: auto; }
pre code { padding: 0; background: none; }
img { max-width: 100%; }
blockquote { margin-left: 0; padding-left: 1rem; border-left: 3px solid var(--line);
  color: var(--dim); }
nav, footer, .dim { color: var(--dim); }
footer { margin-top: 3rem; padding-top: 1rem; border-top: 1px solid var(--line);
  font-size: .875rem; }
input { width: 100%; font: inherit; padding: .5rem .75rem; color: inherit;
  background: var(--bg); border: 1px solid var(--dim); border-radius: 6px; }
ul.pkgs { list-style: none; padding: 0; }
ul.pkgs li { padding: .6rem 0; border-bottom: 1px solid var(--line); }
ul.pkgs p { margin: 0; color: var(--dim); overflow-wrap: anywhere; }
`;

let SCRIPT = `
let search = document.querySelector('#search');
let items = Array.from(document.querySelectorAll('.pkgs li'));
function filter() {
  let query = search.value.trim().toLowerCase();
  for (let item of items) {
    item.hidden = !item.textContent.toLowerCase().includes(query);
  }
}
search.addEventListener('input', filter);
filter();
`;

function sha256(txt) {
  let hash = Crypto.createHash('sha256').update(txt).digest('base64');
  return `'sha256-${hash}'`;
}

Pages.CSP = [
  "default-src 'none'",
  `style-src ${sha256(STYLE)}`,
  `script-src ${sha256(SCRIPT)}`,
  'img-src https: data:',
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function stripTags(html) {
  return html.replace(/<[^>]*>/g, '').trim();
}

function layout(site, title, body) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>${STYLE}</style>
</head>
<body>
<nav><a href="/">${escapeHtml(site.host)}</a></nav>
${body}
<footer>
A self-hosted instance of <a href="https://github.com/webinstall/webi-installers">Webi</a>,
not operated by the Webi project.
<a href="${escapeHtml(site.sourceUrl)}">Source</a> (MPL-2.0).
</footer>
</body>
</html>
`;
}

function installCommands(site, pkg, { bash, windows }) {
  let html = '';
  if (bash) {
    html += `<p>macOS, Linux</p>
<pre><code>curl -sS ${site.baseurl}/${pkg} | sh</code></pre>\n`;
  }
  if (windows) {
    html += `<p>Windows</p>
<pre><code>curl.exe ${site.baseurl}/ms/${pkg} | powershell</code></pre>\n`;
  }
  return html;
}

Pages.renderHome = function (site, items) {
  let list = items.map(function (item) {
    let name = escapeHtml(item.name);
    // some READMEs put block markup in the tagline
    let tagline = stripTags(item.tagline || '');
    return `<li><a href="/${name}">${name}</a><p>${tagline}</p></li>`;
  });

  let body = `<h1>Install developer tools with one command</h1>
<p>Each tool goes into <code>~/.local</code>, straight from its official
release. No <code>sudo</code>, no package manager.</p>
${installCommands(site, 'webi', { bash: true, windows: true })}
<p>Then add any tool, at any version: <code>webi node@lts jq</code></p>
<h2>${items.length} packages</h2>
<input id="search" type="search" placeholder="Filter packages" aria-label="Filter packages">
<ul class="pkgs">
${list.join('\n')}
</ul>
<script>${SCRIPT}</script>`;
  return layout(site, `${site.host}: install developer tools`, body);
};

Pages.renderPackage = function (site, meta) {
  let name = escapeHtml(meta.name);
  let title = meta.title || meta.name;
  let home = '';
  if (/^https?:/.test(meta.homepage || '')) {
    home = `<p><a href="${escapeHtml(meta.homepage)}">Homepage</a></p>`;
  }

  let body = `<h1>${escapeHtml(title)}</h1>
${meta.tagline || ''}
${installCommands(site, name, meta)}
${home}
${meta.examples || ''}`;
  return layout(site, `${title} | ${site.host}`, body);
};

Pages.renderError = function (site, status, message) {
  let body = `<h1>${status}</h1>
<p>${escapeHtml(message)}</p>
<p><a href="/">See all packages</a></p>`;
  return layout(site, `${status} | ${site.host}`, body);
};

// `webi --list` parses this with `cut`, so each <loc> needs its own line
Pages.renderSitemap = function (site, items) {
  let urls = items.map(function (item) {
    return `<url>\n<loc>${site.baseurl}/${escapeHtml(item.name)}</loc>\n</url>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls.join('\n')}
</urlset>
`;
};
