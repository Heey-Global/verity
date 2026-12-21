# Trixie, not Bookworm: matrix-sdk 0.21 links rusqlite 0.43 (libsqlite3-sys 0.40)
# against the system SQLite and calls sqlite3_set_clientdata, which needs SQLite
# 3.44 or later.
# Bookworm ships 3.40. Builder and runtime must share the Debian release so the
# binary finds the libsqlite3 it was linked against.
FROM rust:1.100.1-slim-trixie@sha256:bdf548b9314415469f081d13981d641e7720fb716ca288af2006993cdf8fd819 AS builder

RUN apt-get update && apt-get install -y --no-install-recommends build-essential cmake pkg-config libsqlite3-dev \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /build
# Dependencies compile in a layer keyed only by the manifest and lockfile, so a
# connector source change rebuilds one crate instead of all of matrix-sdk (a cold
# build ran 21 minutes on ARM64). `-j 3` matches the three CPUs the CI and
# release builders are capped at.
#
# The placeholder crate must never reach the image: it starts, prints nothing
# and exits 0, so a restart policy loops on it silently. `cargo clean -p` lets
# Cargo remove the placeholder's artifacts wherever its target layout keeps them
# (hand-written globs into `target/` go stale when that layout changes), the
# `touch` makes the real sources newer than any fingerprint that survives, and
# the final `--version` check fails the build if the placeholder ships anyway.
COPY connectors/matrix/Cargo.toml connectors/matrix/Cargo.lock ./
RUN mkdir src && echo 'fn main() {}' > src/main.rs \
    && cargo build --locked --release -j 3 \
    && cargo clean --release -p verity-matrix-connector \
    && rm -rf src
COPY connectors/matrix/src ./src
RUN touch src/*.rs \
    && cargo build --locked --release -j 3 \
    && version="$(target/release/verity-matrix-connector --version)" \
    && echo "$version" \
    && echo "$version" | grep -qx 'verity-matrix-connector [0-9][0-9A-Za-z.+-]*'

FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates libsqlite3-0 \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --uid 10001 --home-dir /data verity \
    && mkdir /data && chown 10001:10001 /data
COPY --from=builder /build/target/release/verity-matrix-connector /usr/local/bin/verity-matrix-connector
USER 10001:10001
VOLUME ["/data"]
ENV MATRIX_DATA_DIR=/data
ENTRYPOINT ["/usr/local/bin/verity-matrix-connector"]
