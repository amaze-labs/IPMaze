# syntax=docker/dockerfile:1.7

# =============================================================================
# IPMaze speedtest agent (Go).
# Build: docker build -t ipmaze-agent ./integrations/speedtest
# =============================================================================

FROM --platform=$BUILDPLATFORM golang:1.24-alpine AS builder
WORKDIR /src
COPY go.mod ./
COPY main.go ./
ARG TARGETOS
ARG TARGETARCH
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH \
    go build -ldflags="-s -w" -trimpath -o /out/ipmaze-agent .

FROM alpine:3.22
ARG TARGETARCH
# Pin the Ookla speedtest CLI version and verify its SHA-256. Without
# the checksum the build silently picks up whatever bytes are at the
# URL — supply-chain trust is implicit in the TLS / DNS chain to
# install.speedtest.net, which is more trust than I want to spend on
# a closed-source binary that runs in the agent.
#
# Regenerate the checksums when bumping SPEEDTEST_VERSION:
#   curl -sSL https://install.speedtest.net/app/cli/ookla-speedtest-${V}-linux-x86_64.tgz   | sha256sum
#   curl -sSL https://install.speedtest.net/app/cli/ookla-speedtest-${V}-linux-aarch64.tgz | sha256sum
ARG SPEEDTEST_VERSION=1.2.0
ARG SPEEDTEST_SHA256_AMD64=5690596c54ff9bed63fa3732f818a05dbc2db19ad36ed68f21ca5f64d5cfeeb7
ARG SPEEDTEST_SHA256_ARM64=3953d231da3783e2bf8904b6dd72767c5c6e533e163d3742fd0437affa431bd3
RUN apk add --no-cache ca-certificates tzdata curl tar \
 && case "$TARGETARCH" in \
      amd64) ARCH=x86_64;   SHA="$SPEEDTEST_SHA256_AMD64" ;; \
      arm64) ARCH=aarch64;  SHA="$SPEEDTEST_SHA256_ARM64" ;; \
      *) echo "unsupported arch: $TARGETARCH"; exit 1 ;; \
    esac \
 && curl -fsSL "https://install.speedtest.net/app/cli/ookla-speedtest-${SPEEDTEST_VERSION}-linux-${ARCH}.tgz" -o /tmp/st.tgz \
 && echo "$SHA  /tmp/st.tgz" | sha256sum -c - \
 && tar -xzf /tmp/st.tgz -C /usr/local/bin/ speedtest \
 && rm /tmp/st.tgz \
 && chmod +x /usr/local/bin/speedtest \
 && apk del curl tar

RUN addgroup -g 1000 -S agent && adduser -u 1000 -S agent -G agent
WORKDIR /home/agent

COPY --from=builder /out/ipmaze-agent /usr/local/bin/ipmaze-agent

USER 1000

ENV AGENT_INTERVAL_SECONDS=3600 \
    AGENT_LOG_LEVEL=INFO

ENTRYPOINT ["/usr/local/bin/ipmaze-agent"]
