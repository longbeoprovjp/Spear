# Spear web client: our Element Call fork embedded into our Cinny fork. Both are rebuilt from their
# pinned upstream commit plus our files and patches (scripts/fork.sh). Build context is the repo root.

FROM alpine:3.22 AS sources
RUN apk add --no-cache git
WORKDIR /spear
COPY scripts/fork.sh scripts/
COPY element-call element-call
COPY client client
RUN sh scripts/fork.sh prepare element-call /src/element-call \
  && sh scripts/fork.sh prepare client /src/client \
  && rm -rf /src/*/.git

## Element Call (embedded package)
FROM node:24.13.1-alpine AS element-call
WORKDIR /src
RUN corepack enable
COPY --from=sources /src/element-call/package.json /src/element-call/pnpm-lock.yaml /src/element-call/pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile --ignore-pnpmfile
COPY --from=sources /src/element-call/ ./
ENV NODE_OPTIONS=--max-old-space-size=6144
RUN pnpm run build:embedded --sourcemap=false

## Cinny
FROM node:24.13.1-alpine AS cinny
WORKDIR /src
COPY --from=sources /src/client/.npmrc /src/client/package.json /src/client/package-lock.json ./
RUN npm ci
COPY --from=sources /src/client/ ./
# Swap the npm-published Element Call for ours; Cinny's vite config copies this dist/ into
# public/element-call.
RUN rm -rf node_modules/@element-hq/element-call-embedded/dist
COPY --from=element-call /src/dist node_modules/@element-hq/element-call-embedded/dist
ENV NODE_OPTIONS=--max_old_space_size=4096
RUN npm run build -- --sourcemap=false

## Serve
FROM nginx:1.31.11-alpine
COPY --from=cinny /src/dist /app
COPY --from=cinny /src/docker-nginx.conf /etc/nginx/conf.d/default.conf
# Two workers are enough to serve static files for a small Spear instance.
RUN sed -i 's/^worker_processes  auto;/worker_processes  2;/' /etc/nginx/nginx.conf \
  && rm -rf /usr/share/nginx/html \
  && ln -s /app /usr/share/nginx/html
