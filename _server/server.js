'use strict';

// HTTP server for a self-hosted Webi instance.
//
// Everything about *what* to install lives in ../_webi and ../<package>.
// This only maps URLs onto it. See ./README.md for the routes and settings.

let Fs = require('node:fs/promises');
let Http = require('node:http');
let Path = require('node:path');

let Builds = require('../_webi/builds.js');
let InstallerServer = require('../_webi/serve-installer.js');
let Projects = require('../_webi/projects.js');
let Releases = require('../_webi/transform-releases.js');
let RewriteHost = require('../_webi/rewrite-host.js');
let UaDetect = require('../_webi/ua-detect.js');
let Pages = require('./pages.js');

let Server = module.exports;

let INSTALLERS_DIR = Path.join(__dirname, '..');
let INDEX_STALE = 60 * 1000;

// Values from the URL end up in shell scripts and file paths
let NAME_RE = /^[a-zA-Z0-9][\w.+-]*$/;
let TAG_RE = /^[\w.+-]*$/;
let PARAM_RE = /^[\w.,+*-]*$/;

let TYPES = {
  html: 'text/html; charset=utf-8',
  json: 'application/json; charset=utf-8',
  text: 'text/plain; charset=utf-8',
  xml: 'application/xml; charset=utf-8',
};

function httpError(status, message) {
  let err = new Error(message);
  err.status = status;
  return err;
}

let HOST_RE = /^[a-z0-9.-]+(:\d+)?$/i;
let LOCAL_RE = /^(localhost|[\d.]+)(:\d+)?$/;

Server.parseBaseurl = function (str) {
  let url = new URL(str);
  let isWeb = url.protocol === 'https:' || url.protocol === 'http:';
  if (!isWeb || url.origin !== str.replace(/\/$/, '')) {
    throw new Error(
      `WEBI_BASEURL must look like 'https://example.com', not '${str}'`,
    );
  }
  return url.origin;
};

/**
 * The origin that the client used, so that any domain can be proxied here.
 *
 * The result goes into scripts that are piped to a shell, so the host is
 * strictly validated, and responses must never be cached across hosts.
 */
Server.getBaseurl = function (req) {
  let host = req.headers.host || '';
  if (!HOST_RE.test(host)) {
    throw httpError(400, 'invalid Host header');
  }

  let proto = (req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  if (proto !== 'https' && proto !== 'http') {
    // Not every proxy sends the header. A domain name is almost certainly
    // behind HTTPS, and guessing http would downgrade `curl | sh`.
    proto = LOCAL_RE.test(host) ? 'http' : 'https';
  }
  let url = `${proto}://${host}`;
  if (!URL.canParse(url)) {
    throw httpError(400, 'invalid Host header');
  }
  return new URL(url).origin;
};

/**
 * @param {String} str - ex: ghproxy.io or https://ghproxy.io
 * @returns {String} what to put before '/https://github.com/...'
 */
Server.parseGithubProxy = function (str) {
  if (!str) {
    return '';
  }
  let proxy = /^https?:\/\//.test(str) ? str : `https://${str}`;
  proxy = proxy.replace(/\/+$/, '');
  if (!/^https?:\/\/[\w.-]+(:\d+)?(\/[\w./-]+)?$/.test(proxy)) {
    throw new Error(
      `WEBI_GITHUB_PROXY must look like 'ghproxy.io', not '${str}'`,
    );
  }
  return proxy;
};

function parsePkg(str) {
  let [name, ...tags] = str.split('@');
  let tag = tags.join('@');
  if (!NAME_RE.test(name) || !TAG_RE.test(tag)) {
    throw httpError(404, `invalid package name '${str}'`);
  }
  return { name, tag };
}

function getParams(url) {
  let params = {};
  for (let [key, value] of url.searchParams) {
    if (!PARAM_RE.test(value)) {
      throw httpError(400, `invalid value for '${key}'`);
    }
    params[key] = value;
  }
  return params;
}

/** Resolve aliases (golang => go) and check that the package exists */
async function getProject(name) {
  let proj = await Builds.getProjectType(name);
  if (proj.type === 'alias') {
    name = Path.basename(proj.detail);
    proj = await Builds.getProjectType(name);
  }
  if (!['valid', 'selfhosted'].includes(proj.type)) {
    throw httpError(404, `no such package '${name}'`);
  }
  return { name, type: proj.type };
}

async function exists(path) {
  return Fs.access(path).then(
    () => true,
    () => false,
  );
}

/**
 * Without its release cache a package looks just like one that never has
 * releases, which would produce a confusing "0.0.0" installer.
 */
async function assertReady(proj) {
  if (proj.type === 'valid') {
    return;
  }
  let conf = Path.join(INSTALLERS_DIR, proj.name, 'releases.conf');
  if (await exists(conf)) {
    throw httpError(
      503,
      `releases for '${proj.name}' have not been fetched yet, try again later`,
    );
  }
}

function wantsHtml(req) {
  return /text\/html/.test(req.headers.accept || '');
}

function wantsPowerShell(req) {
  let ua = req.headers['user-agent'] || '';
  return /PowerShell|^MS\b|^windows/i.test(ua);
}

function send(res, status, type, body) {
  res.statusCode = status;
  res.setHeader('Content-Type', type);
  res.setHeader('Content-Length', Buffer.byteLength(body));
  res.end(body);
}

Server.create = function ({ baseurl = '', githubProxy = '', sourceUrl }) {
  // optional: without it, each request uses the domain it came in on
  let fixedBaseurl = baseurl ? Server.parseBaseurl(baseurl) : '';

  githubProxy = Server.parseGithubProxy(githubProxy);

  let index = { items: null, updated: 0 };
  async function getIndex() {
    if (Date.now() - index.updated > INDEX_STALE) {
      let items = await Projects.all();
      index.items = items.filter((item) => item.bash || item.windows);
      index.updated = Date.now();
    }
    return index.items;
  }

  function sendScript(site, res, script, pkg) {
    let txt = script.replace(/CHEATSHEET_URL/g, `${site.baseurl}/${pkg}`);
    send(res, 200, TYPES.text, RewriteHost.rewrite(txt, site.baseurl));
  }

  // GET /node@lts  (curl | sh)
  async function serveBootstrap(site, res, pkgStr, isPowerShell) {
    let { name, tag } = parsePkg(pkgStr);
    let proj = await getProject(name);
    await assertReady(proj);

    let ext = isPowerShell ? 'ps1' : 'sh';
    let file = Path.join(INSTALLERS_DIR, proj.name, `install.${ext}`);
    if (!(await exists(file))) {
      let os = isPowerShell ? 'Windows' : 'macOS and Linux';
      throw httpError(404, `'${proj.name}' has no installer for ${os}`);
    }

    let script;
    if (isPowerShell) {
      let exename = [proj.name, tag].filter(Boolean).join('@');
      script = await InstallerServer.getPwshCurlPipeBootstrap({
        baseurl: site.baseurl,
        pkg: proj.name,
        ver: tag,
        exename,
      });
    } else {
      script = await InstallerServer.getPosixCurlPipeBootstrap({
        baseurl: site.baseurl,
        pkg: proj.name,
        ver: tag,
      });
    }
    sendScript(site, res, script, proj.name);
  }

  // GET /api/installers/node@lts.sh?formats=tar,zip
  async function serveInstaller(site, req, res, pkgStr, ext, params) {
    let { name, tag } = parsePkg(pkgStr);
    let proj = await getProject(name);
    await assertReady(proj);

    let ua = req.headers['user-agent'] || '';
    if (params.os) {
      ua = [params.os, params.arch, params.libc].filter(Boolean).join(' ');
    }
    let formats = (params.formats || '').split(',').filter(Boolean);

    let script;
    try {
      script = await InstallerServer.serveInstaller(
        site.baseurl,
        ua,
        proj.name,
        tag,
        ext,
        formats,
        params.libc,
        githubProxy,
      );
    } catch (e) {
      if (e.code === 'ENOENT') {
        throw httpError(404, `'${proj.name}' has no install.${ext}`);
      }
      if (/could not be identified/.test(e.message)) {
        throw httpError(400, 'could not detect the OS from the User-Agent');
      }
      throw e;
    }
    sendScript(site, res, script, proj.name);
  }

  // GET /api/releases/node@lts.json?os=linux&arch=amd64&limit=10
  async function serveReleases(res, pkgStr, ext, params) {
    let { name, tag } = parsePkg(pkgStr);
    let proj = await getProject(name);
    await assertReady(proj);

    let channel = params.channel || '';
    let lts = params.lts === 'true' || params.lts === '1';
    let ver = tag.replace(/^v/, '');
    if (ver === 'lts') {
      lts = true;
      ver = '';
    } else if (/^(stable|latest|rc|preview|pre|dev|beta|alpha)$/.test(ver)) {
      channel = ver === 'latest' ? '' : ver;
      ver = '';
    }

    function any(value) {
      return !value || value === '-' ? '' : value;
    }
    let all = await Releases.getReleases({
      pkg: proj.name,
      ver: ver.replace(/[.+*]/g, '\\$&'),
      os: any(params.os),
      arch: any(params.arch),
      libc: any(params.libc),
      lts,
      channel,
      formats: (params.formats || '').split(',').filter(Boolean),
      limit: parseInt(params.limit, 10) || 0,
    });

    if (ext === 'json') {
      let space = params.pretty ? 2 : 0;
      send(res, 200, TYPES.json, JSON.stringify(all, null, space) + '\n');
      return;
    }

    let rows = all.releases.map(function (rel) {
      return [
        rel.version,
        rel.lts === true ? 'lts' : '-',
        rel.channel,
        rel.date,
        rel.os,
        rel.arch,
        rel.ext,
        '-',
        rel.download,
        rel.name,
        rel.comment || '',
      ].join('\t');
    });
    if (params.pretty) {
      rows.unshift(
        '#version\tlts\tchannel\tdate\tos\tarch\text\thash\tdownload\tname\tcomment',
      );
    }
    send(res, 200, TYPES.text, rows.join('\n') + '\n');
  }

  // GET /packages/webi/webi.sh
  async function serveFile(site, res, segments) {
    let isHidden = segments.some((s) => !s || /^[._~]/.test(s));
    if (isHidden || segments.length < 2) {
      throw httpError(404, 'not found');
    }
    let proj = await getProject(segments[0]);

    let pkgdir = await Fs.realpath(Path.join(INSTALLERS_DIR, proj.name));
    let file = Path.join(pkgdir, ...segments.slice(1));
    let real = await Fs.realpath(file).catch(() => '');
    let stat = real && (await Fs.stat(real));
    // no `..` or symlink may lead out of the package
    if (!real.startsWith(pkgdir + Path.sep) || !stat.isFile()) {
      throw httpError(404, 'not found');
    }

    let buf = await Fs.readFile(real);
    if (buf.includes(0)) {
      res.setHeader('Content-Type', 'application/octet-stream');
      res.end(buf);
      return;
    }
    let txt = RewriteHost.rewrite(buf.toString('utf8'), site.baseurl);
    send(res, 200, TYPES.text, txt);
  }

  // GET /node  (browser)
  async function servePackagePage(site, res, pkgStr) {
    let { name } = parsePkg(pkgStr);
    let proj = await getProject(name);
    let meta = await Projects.get(proj.name);
    meta.name = proj.name;
    let html = Pages.renderPackage(site, meta);
    send(res, 200, TYPES.html, RewriteHost.rewrite(html, site.baseurl));
  }

  async function route(site, req, res) {
    /* jshint maxcomplexity: 30 */
    let url = new URL(req.url, 'http://localhost');
    let path = decodeURIComponent(url.pathname);
    let segments = path.split('/').slice(1);
    let [first, second, third] = segments;

    if (path === '/healthz') {
      return send(res, 200, TYPES.text, 'ok\n');
    }
    if (path === '/robots.txt') {
      let robots = `User-agent: *\nDisallow: /api/\nSitemap: ${site.baseurl}/sitemap.xml\n`;
      return send(res, 200, TYPES.text, robots);
    }
    if (path === '/sitemap.xml') {
      let items = await getIndex();
      return send(res, 200, TYPES.xml, Pages.renderSitemap(site, items));
    }
    if (path === '/faq') {
      res.setHeader('Location', 'https://webinstall.dev/faq');
      return send(res, 302, TYPES.text, 'https://webinstall.dev/faq\n');
    }

    if (first === 'api') {
      let params = getParams(url);
      let match = (third || '').match(/^(.+)\.(sh|ps1|json|tab|csv)$/);
      if (second === 'debug') {
        let ua = req.headers['user-agent'] || '';
        let info = {
          ua,
          os: UaDetect.os(ua),
          arch: UaDetect.arch(ua),
          libc: UaDetect.libc(ua),
        };
        return send(res, 200, TYPES.json, JSON.stringify(info, null, 2) + '\n');
      }
      if (match && segments.length === 3) {
        let isScript = match[2] === 'sh' || match[2] === 'ps1';
        if (second === 'installers' && isScript) {
          return serveInstaller(site, req, res, match[1], match[2], params);
        }
        if (second === 'releases' && !isScript) {
          return serveReleases(res, match[1], match[2], params);
        }
      }
      throw httpError(404, 'not found');
    }

    if (first === 'packages') {
      return serveFile(site, res, segments.slice(1));
    }

    // `curl.exe` doesn't say that it's running on Windows, so /ms/ does.
    if (first === 'ms' && segments.length <= 2) {
      return serveBootstrap(site, res, second || 'webi', true);
    }

    let isPkg = segments.length === 1 || (segments.length === 2 && !second);
    if (!isPkg) {
      throw httpError(404, 'not found');
    }
    if (!wantsHtml(req)) {
      return serveBootstrap(site, res, first || 'webi', wantsPowerShell(req));
    }
    if (!first) {
      let html = Pages.renderHome(site, await getIndex());
      return send(
        res,
        200,
        TYPES.html,
        RewriteHost.rewrite(html, site.baseurl),
      );
    }
    return servePackagePage(site, res, first);
  }

  function sendError(site, req, res, err) {
    let status = err.status || (err instanceof URIError ? 400 : 500);
    let message = err.message;
    if (status === 500) {
      console.error(`[ERROR] ${req.method} ${req.url}`, err);
      message = 'internal server error';
    }
    if (res.headersSent) {
      res.destroy();
      return;
    }
    if (status === 503) {
      res.setHeader('Retry-After', '60');
    }

    if (/^\/(api|packages)\//.test(req.url)) {
      return send(res, status, TYPES.text, `error: ${message}\n`);
    }
    if (wantsHtml(req)) {
      return send(
        res,
        status,
        TYPES.html,
        Pages.renderError(site, status, message),
      );
    }
    // This is likely being piped to a shell without `curl -f`,
    // so it has to be a valid script in both sh and PowerShell.
    let safe = message.replace(/[^\w .,:@-]/g, '');
    send(res, status, TYPES.text, `echo "error: ${safe}"\nexit 1\n`);
  }

  return Http.createServer(function (req, res) {
    // the same URL is a web page or a script depending on the client
    res.setHeader('Vary', 'Accept, User-Agent, X-Forwarded-Proto');
    res.setHeader('Cache-Control', 'private, no-cache');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', Pages.CSP);

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.setHeader('Allow', 'GET, HEAD');
      send(res, 405, TYPES.text, 'method not allowed\n');
      return;
    }

    let site = { baseurl: fixedBaseurl, host: 'Webi', sourceUrl };
    try {
      site.baseurl = site.baseurl || Server.getBaseurl(req);
      site.host = new URL(site.baseurl).host;
    } catch (err) {
      sendError(site, req, res, err);
      return;
    }
    route(site, req, res).catch((err) => sendError(site, req, res, err));
  });
};

function main() {
  let baseurl = process.env.WEBI_BASEURL || '';
  let githubProxy = process.env.WEBI_GITHUB_PROXY || '';
  let port = parseInt(process.env.PORT, 10) || 3080;
  let sourceUrl =
    process.env.WEBI_SOURCE_URL ||
    'https://github.com/webinstall/webi-installers';

  let server = Server.create({ baseurl, githubProxy, sourceUrl });
  server.listen(port, function () {
    console.info(`Serving ${baseurl || 'any domain'} on port ${port}`);
  });
  function stop() {
    server.close(() => process.exit(0));
    server.closeIdleConnections();
  }
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

if (require.main === module) {
  main();
}
