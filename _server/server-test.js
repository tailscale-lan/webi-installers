'use strict';

// node --test _server/server-test.js

let Assert = require('node:assert/strict');
let Crypto = require('node:crypto');
let Fs = require('node:fs/promises');
let Http = require('node:http');
let Os = require('node:os');
let Path = require('node:path');
let Test = require('node:test');

// the cache location is resolved from $HOME when the modules load
let home = require('node:fs').mkdtempSync(Path.join(Os.tmpdir(), 'webi-'));
process.env.HOME = home;
process.env.USERPROFILE = home;
let cacheDir = Path.join(home, '.cache/webi/legacy');

let Server = require('./server.js');

let BASEURL = 'https://webi.example';
let LINUX = { 'User-Agent': 'curl Linux/6.1 x86_64/unknown gnu' };
let BROWSER = { 'User-Agent': 'Mozilla/5.0', Accept: 'text/html' };
let testUrl = '';
let server;

async function writeCache(version, seconds) {
  let name = `bat-v${version}-x86_64-unknown-linux-gnu.tar.gz`;
  let data = {
    oses: ['linux'],
    arches: ['amd64'],
    libcs: ['gnu'],
    formats: ['tar.gz'],
    releases: [
      {
        name,
        version,
        lts: false,
        channel: 'stable',
        date: '2026-01-01',
        os: 'linux',
        arch: 'amd64',
        libc: 'gnu',
        ext: 'tar.gz',
        download: `https://example.com/${name}`,
      },
    ],
  };
  await Fs.writeFile(`${cacheDir}/bat.json`, JSON.stringify(data));
  await Fs.writeFile(`${cacheDir}/bat.updated.txt`, String(seconds));
}

async function get(path, headers = LINUX) {
  let resp = await fetch(`${testUrl}${path}`, { headers, redirect: 'manual' });
  return {
    status: resp.status,
    headers: resp.headers,
    body: await resp.text(),
  };
}

Test.before(async function () {
  await Fs.mkdir(cacheDir, { recursive: true });
  await writeCache('1.0.0', 1000);
  server = Server.create({ baseurl: BASEURL, sourceUrl: 'https://x.example' });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  testUrl = `http://127.0.0.1:${server.address().port}`;
});

Test.after(async function () {
  server.close();
  server.closeAllConnections();
  await Fs.rm(home, { recursive: true });
});

Test.test('one URL serves sh, PowerShell, or HTML by client', async () => {
  let sh = await get('/bat@1.0');
  Assert.match(sh.body, /^#!\/bin\/sh/);
  Assert.match(sh.body, /WEBI_PKG='bat@1\.0'/);
  Assert.match(sh.body, /WEBI_HOST='https:\/\/webi\.example'/);

  let ps1 = await get('/bat', { 'User-Agent': 'MS' });
  Assert.match(ps1.body, /webi-pwsh\.ps1" "bat"/);
  let ms = await get('/ms/bat');
  Assert.equal(ms.body, ps1.body);

  let html = await get('/bat', BROWSER);
  Assert.match(html.body, /^<!DOCTYPE html>/);
  Assert.match(html.body, /curl -sS https:\/\/webi\.example\/bat \| sh/);
});

// fetch() doesn't allow setting Host
async function getAs(url, headers) {
  return new Promise(function (resolve, reject) {
    Http.get(url, { headers }, async function (res) {
      let body = '';
      for await (let chunk of res) {
        body += chunk;
      }
      resolve({ status: res.statusCode, body });
    }).on('error', reject);
  });
}

Test.test('a fixed baseurl ignores the Host header', async () => {
  let { body } = await getAs(`${testUrl}/bat`, { host: 'other.example' });
  Assert.match(body, /WEBI_HOST='https:\/\/webi\.example'/);
  Assert.doesNotMatch(body, /other\.example/);
});

Test.test('without a baseurl, any proxied domain works', async (t) => {
  let any = Server.create({ sourceUrl: 'https://x.example' });
  await new Promise((resolve) => any.listen(0, '127.0.0.1', resolve));
  t.after(() => any.close());
  let url = `http://127.0.0.1:${any.address().port}`;

  let cases = [
    [{ host: 'a.example', 'x-forwarded-proto': 'https' }, 'https://a.example'],
    [{ host: 'b.example' }, 'https://b.example'],
    [{ host: 'c.example', 'x-forwarded-proto': 'http' }, 'http://c.example'],
    [{ host: '192.168.1.5:3080' }, 'http://192.168.1.5:3080'],
  ];
  for (let [headers, expected] of cases) {
    let boot = await getAs(`${url}/bat`, headers);
    Assert.ok(boot.body.includes(`WEBI_HOST='${expected}'`), expected);
    let file = await getAs(`${url}/packages/webi/webi.sh`, headers);
    let sha1 = Crypto.createHash('sha1').update(file.body).digest('hex');
    Assert.ok(boot.body.includes(`WEBI_CHECKSUM='${sha1.slice(0, 8)}'`));
  }

  for (let host of [
    "x';id;'",
    '$(id)',
    'a.example/x',
    'u@a.example',
    '999.1.1.1',
  ]) {
    let bad = await getAs(`${url}/bat`, { host });
    Assert.equal(bad.status, 400, host);
    Assert.equal(bad.body, 'echo "error: invalid Host header"\nexit 1\n');
  }
});

Test.test('the webi.sh checksum matches the file as served', async () => {
  let boot = await get('/bat');
  let file = await get('/packages/webi/webi.sh');
  let sha1 = Crypto.createHash('sha1').update(file.body).digest('hex');
  Assert.ok(boot.body.includes(`WEBI_CHECKSUM='${sha1.slice(0, 8)}'`));
  Assert.doesNotMatch(file.body, /https:\/\/webinstall\.dev/);
});

Test.test('releases that webicached adds later are picked up', async () => {
  let path = '/api/installers/bat.sh?formats=tar';
  let first = await get(path);
  Assert.match(first.body, /WEBI_VERSION='1\.0\.0'/);

  await writeCache('1.1.0', 2000);
  let second = await get(path);
  Assert.match(second.body, /WEBI_VERSION='1\.1\.0'/);
  Assert.match(second.body, /PKG_OSES='linux'/);
});

Test.test('only installs that use GitHub get the GitHub proxy', async (t) => {
  let app = Server.create({ githubProxy: 'proxy.example', sourceUrl: '' });
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve));
  t.after(() => app.close());
  let url = `http://127.0.0.1:${app.address().port}/api/installers`;
  let headers = { host: 'a.example', 'user-agent': LINUX['User-Agent'] };

  // clones from GitHub in install.sh, but has no releases
  let vim = await getAs(`${url}/nerdfont.sh`, headers);
  Assert.match(vim.body, /WEBI_GITHUB_PROXY='https:\/\/proxy\.example'/);
  let ps1 = await getAs(`${url}/nerdfont.ps1`, headers);
  Assert.match(ps1.body, /WEBI_GITHUB_PROXY = 'https:\/\/proxy\.example'/);

  // the test release is on example.com
  let bat = await getAs(`${url}/bat.sh`, headers);
  Assert.match(bat.body, /WEBI_GITHUB_PROXY=''/);

  Assert.throws(() => Server.parseGithubProxy("x.example';id;'"));
});

Test.test('serves release lists as JSON and TSV', async () => {
  let json = await get('/api/releases/bat.json?os=linux&limit=1');
  Assert.equal(JSON.parse(json.body).releases.length, 1);
  let tab = await get('/api/releases/bat.tab?os=linux');
  Assert.equal(tab.body.split('\t')[2], 'stable');
});

Test.test('errors are safe to pipe to a shell', async () => {
  let missing = await get('/doesntexist');
  Assert.equal(missing.status, 404);
  Assert.match(missing.body, /^echo "error: [^"$`]*"\nexit 1\n$/);

  // has a releases.conf, but nothing fetched yet
  Assert.equal((await get('/jq')).status, 503);
});

Test.test('refuses paths outside of packages and odd input', async () => {
  let paths = [
    '/packages/webi/%2e%2e%2f%2e%2e%2fpackage.json',
    '/packages/_webi/builds.js',
    '/packages/package.json',
    '/bat%27%3Bid',
  ];
  for (let path of paths) {
    Assert.equal((await get(path)).status, 404, path);
  }
  let bad = await get('/api/installers/bat.sh?formats=$(id)');
  Assert.equal(bad.status, 400);
});

Test.test('every package has a page, listed in the sitemap', async () => {
  let { body } = await get('/sitemap.xml');
  let names = Array.from(body.matchAll(/<loc>https:\/\/[^/]+\/(.*)<\/loc>/g));
  Assert.ok(names.length > 100);
  for (let [, name] of names) {
    let page = await get(`/${name}`, BROWSER);
    Assert.equal(page.status, 200, name);
  }
});

Test.test('rejects a baseurl that is not an origin', () => {
  Assert.throws(() => Server.parseBaseurl('https://webi.run/path'));
  Assert.throws(() => Server.parseBaseurl('file:///etc'));
  Assert.equal(Server.parseBaseurl('https://webi.run/'), 'https://webi.run');
});
