'use strict';

// A stand-in for ghproxy.io, for .github/workflows/install.yml
// GET /https://github.com/... responds with the content of that URL

let Http = require('node:http');
let Readable = require('node:stream').Readable;

let server = Http.createServer(async function (req, res) {
  let url = req.url.slice(1);
  console.info(`proxied: ${url}`);
  if (!url.startsWith('https://github.com/')) {
    res.statusCode = 403;
    res.end();
    return;
  }
  let resp = await fetch(url);
  res.statusCode = resp.status;
  Readable.fromWeb(resp.body).pipe(res);
});

server.listen(9000, '127.0.0.1');
