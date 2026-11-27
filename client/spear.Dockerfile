# Spear web client: our Element Call fork built from ../element-call, embedded into our
# Cinny fork. Build context is the repo root (see server/docker-compose.yml).

## Element Call (embedded package)
FROM node:24.13.1-alpine AS element-call
WORKDIR /src
RUN corepack enable
COPY element-call/package.json element-call/pnpm-lock.yaml element-call/pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile --ignore-pnpmfile
COPY element-call/ ./
ENV NODE_OPTIONS=--max-old-space-size=6144
RUN pnpm run build:embedded

## Cinny
FROM node:24.13.1-alpine AS cinny
WORKDIR /src
COPY client/.npmrc client/package.json client/package-lock.json ./
RUN npm ci
COPY client/ ./
# Swap the npm-published Element Call for ours; Cinny's vite config copies this dist/ into
# public/element-call.
RUN rm -rf node_modules/@element-hq/element-call-embedded/dist
COPY --from=element-call /src/dist node_modules/@element-hq/element-call-embedded/dist
ENV NODE_OPTIONS=--max_old_space_size=4096
RUN npm run build

## Serve
FROM nginx:1.31.5-alpine
COPY --from=cinny /src/dist /app
COPY --from=cinny /src/docker-nginx.conf /etc/nginx/conf.d/default.conf
RUN rm -rf /usr/share/nginx/html \
  && ln -s /app /usr/share/nginx/html
