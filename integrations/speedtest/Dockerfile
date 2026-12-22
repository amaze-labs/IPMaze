# syntax=docker/dockerfile:1.7

# =============================================================================
# IPMaze speedtest agent (Go).
# Build: docker build -t ipmaze-agent ./integrations/speedtest
# =============================================================================

FROM --platform=$BUILDPLATFORM golang:1.27-alpine@sha256:70bd7ddea8b6cbe5d6943cde279d6b67feb10cc924fb9100d1d8757c1575b280 AS builder
WORKDIR /src
COPY go.mod ./
COPY main.go ./
ARG TARGETOS
ARG TARGETARCH
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH \
    go build -ldflags="-s -w" -trimpath -o /out/ipmaze-agent .

# The default engine, the LibreSpeed CLI (LGPL-3.0), built from source at a
# pinned tag. `go get` checks the module against sum.golang.org, so the
# source is the one everyone else gets for that tag. Its LICENSE ships in
# the image (/usr/share/licenses/librespeed-cli), and the source of this
# exact binary is github.com/librespeed/speedtest-cli at LIBRESPEED_VERSION.
ARG LIBRESPEED_VERSION=v1.0.14
RUN mkdir /librespeed && cd /librespeed \
 && go mod init build >/dev/null 2>&1 \
 && go get github.com/librespeed/speedtest-cli@${LIBRESPEED_VERSION} \
 && CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH \
    go build -ldflags="-s -w" -trimpath -o /out/librespeed-cli github.com/librespeed/speedtest-cli \
 && mkdir -p /out/licenses/librespeed-cli \
 && cp "$(go env GOMODCACHE)/github.com/librespeed/speedtest-cli@${LIBRESPEED_VERSION}/LICENSE" /out/licenses/librespeed-cli/LICENSE

FROM alpine:3.25@sha256:69447917796609cfd4bc55d0e4989e311549510ca3c5ee4eb768e25dce5f78bc
# The LibreSpeed CLI (the default engine) is in the image, built above. The
# Ookla speedtest CLI (AGENT_ENGINE=ookla) is NOT: it is Ookla's closed-source
# software, licensed for personal, non-commercial use, and we don't
# redistribute it. The agent downloads it from install.speedtest.net on the
# operator's machine, pinned by version and SHA-256 (ooklaVersion /
# ooklaArchives in main.go), and only once the operator has accepted Ookla's
# terms with AGENT_ACCEPT_OOKLA_LICENSE=true.
RUN apk add --no-cache ca-certificates tzdata

RUN addgroup -g 1000 -S agent && adduser -u 1000 -S agent -G agent
WORKDIR /home/agent

COPY --from=builder /out/ipmaze-agent /usr/local/bin/ipmaze-agent
COPY --from=builder /out/librespeed-cli /usr/local/bin/librespeed-cli
COPY --from=builder /out/licenses/ /usr/share/licenses/
COPY LICENSE /usr/share/licenses/ipmaze/

USER 1000

ENV AGENT_INTERVAL_SECONDS=3600 \
    AGENT_LOG_LEVEL=INFO

ENTRYPOINT ["/usr/local/bin/ipmaze-agent"]
