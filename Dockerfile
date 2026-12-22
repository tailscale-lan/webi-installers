FROM golang:1.27-alpine AS webicached
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY cmd/ cmd/
COPY internal/ internal/
RUN CGO_ENABLED=0 go build -trimpath -ldflags '-s -w' -o /webicached ./cmd/webicached

FROM node:24-alpine
ENV NODE_ENV=production
WORKDIR /srv/webi
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts
COPY . .
COPY --from=webicached /webicached /usr/local/bin/webicached
# an uninitialized submodule is an empty directory, which only fails at runtime
RUN test -f _webi/build-classifier/host-targets.js \
    || { echo 'error: run `git submodule update --init` first' >&2; exit 1; } \
    && mkdir -p /home/node/.cache/webi \
    && chown -R node:node /home/node/.cache
USER node
EXPOSE 3080
CMD ["node", "_server/server.js"]
