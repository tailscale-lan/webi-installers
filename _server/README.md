# Self-hosting Webi

This runs your own copy of <https://webinstall.dev>. It listens on a local port,
and any domain that you proxy to it (such as `webi.run`) works under its own
name, without further configuration.

## Start it

You need Docker and a
[GitHub token](https://github.com/settings/personal-access-tokens) with public
read-only access. Most release lists come from the GitHub API, which allows only
60 requests per hour without a token.

Save [`docker-compose.yml`](../docker-compose.yml) and
[`example.env`](./example.env) (as `.env`) to a folder, set `GITHUB_TOKEN` in
`.env`, and run:

```sh
docker compose up -d
curl http://127.0.0.1:3080/healthz
```

The first fetch of all release lists takes a while. Until a package has been
fetched, its installer answers `503` and says to try again later. To watch it:

```sh
docker compose logs -f webicached
```

### With 1Panel

1. Create a GitHub token as described above.
2. Containers (容器) > Compose (编排) > Create (创建编排): paste the contents of
   `docker-compose.yml`, and add `GITHUB_TOKEN=...` to the environment variables
   (环境变量).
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
docker compose pull
docker compose up -d
```

In 1Panel, edit the compose project and turn on forced pulling of images
(强制拉取镜像).

## The image

`.github/workflows/docker.yml` publishes `ghcr.io/<owner>/webi-installers` for
amd64 and arm64 on each push to `main`. In a fork:

1. Enable workflows in the repository's Actions tab.
2. After the first run, make the package public: Package settings > Change
   visibility. New packages are private, and then servers can't pull them
   without `docker login`.

To use an image that you built yourself:

```sh
docker build -t webi-installers .
WEBI_IMAGE=webi-installers docker compose up -d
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

| Variable            | Default                                        | Purpose                            |
| ------------------- | ---------------------------------------------- | ---------------------------------- |
| `GITHUB_TOKEN`      | (required)                                     | GitHub API access for `webicached` |
| `WEBI_PORT`         | `3080`                                         | local port to proxy to             |
| `WEBI_IMAGE`        | `ghcr.io/tailscale-lan/webi-installers:latest` | image to run                       |
| `WEBI_GITHUB_PROXY` | `ghproxy.io` in Compose                        | GitHub download fallback           |
| `WEBI_BASEURL`      | the requested domain                           | fixed public address, if set       |

Links to `webinstall.dev`, `webi.sh`, and `webi.ms` are replaced as files are
served (`_webi/rewrite-host.js`). The files in the repository keep the official
URLs, so merging from upstream stays simple.

## GitHub proxy

Many tools are downloaded from GitHub. The install scripts first download a
small part of the file from there. If that fails or takes more than 8 seconds,
or if the download stalls later (macOS and Linux only), they download through
`WEBI_GITHUB_PROXY`, by putting it in front of the URL
(`https://ghproxy.io/https://github.com/...`). This covers release files,
`git clone`, and raw files.

- Any proxy with that URL format works, such as your own
  [gh-proxy](https://github.com/hunshcn/gh-proxy). Set it to nothing
  (`WEBI_GITHUB_PROXY=`) to turn the feature off.
- Whoever runs the proxy can change the files that pass through it, and Webi
  doesn't verify checksums.
- Users can skip the check with `WEBI_GITHUB_DIRECT=yes` or `no`, for example
  `WEBI_GITHUB_DIRECT=no webi bat`.
- This is only for downloads to the user's computer. `webicached` still needs
  direct access to `api.github.com`.

## Develop

```sh
git submodule update --init
npm ci
go run ./cmd/webicached --once node
npm start
npm run test:server
```
