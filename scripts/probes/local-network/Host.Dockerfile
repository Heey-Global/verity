# The disposable Docker host: the pinned daemon and gVisor, plus what builds the topology.
ARG RUNTIME_IMAGE
FROM ${RUNTIME_IMAGE}
RUN apk add --no-cache iproute2 nftables python3
# `dind` prepares nested cgroups, without which runsc cannot create a sandbox here.
ENTRYPOINT ["dind", "sh", "-c", "PROBE_RUNSC=$(ls /opt/verity/runsc/*/runsc) exec python3 /probe/probe.py"]
