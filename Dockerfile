# RUN steps only happen in build stages, which use the native platform,
# so that images for other architectures can be built without emulation.
FROM --platform=$BUILDPLATFORM golang:1.27-alpine AS webicached
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY cmd/ cmd/
COPY internal/ internal/
ARG TARGETOS TARGETARCH
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH \
    go build -trimpath -ldflags '-s -w' -o /webicached ./cmd/webicached

FROM --platform=$BUILDPLATFORM node:24-alpine AS app
WORKDIR /srv/webi
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY . .
# an uninitialized submodule is an empty directory, which only fails at runtime
RUN test -f _webi/build-classifier/host-targets.js \
    || { echo 'error: run `git submodule update --init` first' >&2; exit 1; }
RUN mkdir -p /cache/webi

FROM node:24-alpine
ENV NODE_ENV=production
WORKDIR /srv/webi
COPY --from=webicached /webicached /usr/local/bin/webicached
COPY --from=app --chown=node:node /cache/ /home/node/.cache/
COPY --from=app /srv/webi/ ./
USER node
EXPOSE 3080
CMD ["node", "_server/server.js"]
