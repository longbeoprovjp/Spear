FROM rust:1.99.1-slim-bookworm AS build
WORKDIR /src
COPY Cargo.toml ./
COPY src ./src
RUN cargo build --release

FROM debian:bookworm-slim
COPY --from=build /src/target/release/spear-api /usr/local/bin/spear-api
# Soundboard storage (a Docker volume is mounted here and inherits this ownership).
RUN mkdir -p /var/lib/spear/sounds /var/lib/spear/bots && chown -R 65534:65534 /var/lib/spear
USER 65534
CMD ["spear-api"]
