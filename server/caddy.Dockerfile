# Caddy with two plugins:
#   caddy-dns/duckdns: Let's Encrypt certificates through DuckDNS (DNS-01). Works without opening
#     any ports, e.g. while the domain points at a home/LAN address that the internet can't reach.
#   mholt/caddy-ratelimit (Apache-2.0): per-IP limits on login, signup and invite-code checks,
#     since continuwuity has no login rate limiting of its own.
FROM caddy:2.11.9-builder AS builder
RUN xcaddy build --with github.com/caddy-dns/duckdns@v0.5.0 --with github.com/mholt/caddy-ratelimit@v0.1.0

FROM caddy:2.11.9
COPY --from=builder /usr/bin/caddy /usr/bin/caddy
