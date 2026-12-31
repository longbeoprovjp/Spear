FROM rust:1.99.1-slim-bookworm AS build
WORKDIR /src
COPY Cargo.toml ./
COPY src ./src
RUN cargo build --release

# A new Docker volume inherits the directory ownership from the image.
RUN mkdir -p /runtime/var/lib/spear/sounds /runtime/var/lib/spear/bots

FROM gcr.io/distroless/cc-debian12:nonroot
COPY --chown=65534:65534 --from=build /runtime/var/lib/spear/ /var/lib/spear/
COPY --from=build /src/target/release/spear-api /usr/local/bin/spear-api
USER 65534
CMD ["spear-api"]
