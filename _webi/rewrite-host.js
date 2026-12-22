'use strict';

let RewriteHost = module.exports;

// The installers and docs are written against the official hosts. A self-hosted
// instance swaps those URLs when it serves a file, so the sources stay
// identical to upstream and `git merge` stays easy.
let OFFICIAL_RE =
  /https:\/\/(?:www\.)?(webinstall\.dev|webi\.sh|webi\.ms)(?![\w-]|\.\w)/g;

/**
 * @param {String} txt
 * @param {String} [baseurl] - ex: https://webi.run (no trailing slash)
 */
RewriteHost.rewrite = function (txt, baseurl) {
  if (!baseurl || baseurl === 'https://webinstall.dev') {
    return txt;
  }

  return txt.replace(OFFICIAL_RE, function (_, host) {
    // webi.ms always serves PowerShell, regardless of the User-Agent
    if (host === 'webi.ms') {
      return `${baseurl}/ms`;
    }
    return baseurl;
  });
};
