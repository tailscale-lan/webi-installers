# Self-hosting Webi

This runs your own copy of <https://webinstall.dev>. It listens on a local port,
and any domain that you proxy to it (such as `webi.run`) works under its own
name, without further configuration.

## Start it

You need Docker and a
[GitHub token](https://github.com/settings/personal-access-tokens) with public
read-only access. Most release lists come from the GitHub API, which allows only
60 requests per hour without a token.

```sh
git clone --recurse-submodules https://github.com/tailscale-lan/webi-installers.git
cd ./webi-installers/
cp _server/example.env .env
# edit .env to set GITHUB_TOKEN
docker compose up -d --build
curl http://127.0.0.1:3080/healthz
```

The first fetch of all release lists takes a while. Until a package has been
fetched, its installer answers `503` and says to try again later. To watch it:

```sh
docker compose logs -f webicached
```

### With 1Panel

1. Run the `git clone` and `.env` steps above in a terminal, for example in
   `/opt/webi-installers`.
2. Containers (容器) > Compose (编排) > Create (创建编排): choose the path
   option (路径选择) and select `docker-compose.yml` from that folder. The first
   start builds the image, which takes a few minutes. If it fails or times out,
   run `docker compose up -d --build` in the terminal instead.
3. Websites (网站) > Create (创建网站) > Reverse proxy (反向代理): enter the
   domain, with `http://127.0.0.1:3080` as the proxy address.
4. Enable HTTPS for the website, and leave the proxy cache turned off.

Repeat steps 3 and 4 for each additional domain.

## Reverse proxy

The proxy must pass on the original `Host` header, and should set
`X-Forwarded-Proto`. In nginx or OpenResty:

```nginx
location / {
    proxy_pass http://127.0.0.1:3080;
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

- Don't cache. The same path has different content for each domain and client.
- If the site is on a non-standard port, use `$http_host` instead of `$host`.
- To always use one address, whatever domain was requested, set `WEBI_BASEURL`.

## Update

```sh
git pull --recurse-submodules
docker compose up -d --build
```

## How it fits together

| Service      | What it does                                                  |
| ------------ | ------------------------------------------------------------- |
| `web`        | `_server/server.js`: install scripts, API, web pages          |
| `webicached` | `cmd/webicached`: fetches release lists into the shared cache |

Tools themselves are downloaded from their official sources, not from your
server.

## Routes

| Route                                                | Response                   |
| ---------------------------------------------------- | -------------------------- |
| `/<pkg>@<ver>`                                       | web page, `sh`, or `ps1`   |
| `/ms/<pkg>@<ver>`                                    | always `ps1` (Windows)     |
| `/api/installers/<pkg>@<ver>.sh?formats=tar,zip`     | install script (or `.ps1`) |
| `/api/releases/<pkg>@<ver>.json?os=linux&arch=amd64` | release list (or `.tab`)   |
| `/packages/<pkg>/<file>`                             | static files               |
| `/sitemap.xml`                                       | used by `webi --list`      |
| `/healthz`                                           | health check               |

`/<pkg>` depends on the client. Browsers get the page and PowerShell gets `ps1`.
Everything else gets `sh`, including `curl.exe`, which doesn't say that it's on
Windows. That's what `/ms/` is for (the official site uses `webi.ms`):

```sh
curl.exe https://webi.run/ms/node | powershell
```

## Settings

| Variable       | Default              | Purpose                            |
| -------------- | -------------------- | ---------------------------------- |
| `GITHUB_TOKEN` | (required)           | GitHub API access for `webicached` |
| `WEBI_PORT`    | `3080`               | local port to proxy to             |
| `WEBI_BASEURL` | the requested domain | fixed public address, if set       |

Links to `webinstall.dev`, `webi.sh`, and `webi.ms` are replaced as files are
served (`_webi/rewrite-host.js`). The files in the repository keep the official
URLs, so merging from upstream stays simple.

## Develop

```sh
git submodule update --init
npm ci
go run ./cmd/webicached --once node
npm start
npm run test:server
```
