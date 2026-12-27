# The parts of the Server image the guard uses: its base, its nft and the built entrypoint.
ARG NFTABLES_IMAGE
FROM ${NFTABLES_IMAGE} AS nftables
FROM node:26.15.1-bookworm-slim@sha256:91800df00693b328158b9ed5ed77eb28d63afdba500fed37789eed57dc17e214
COPY --from=nftables /nft/ /usr/local/
COPY guard /app/packages/server/dist
