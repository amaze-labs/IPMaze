# syntax=docker/dockerfile:1.7

# =============================================================================
# IPMaze speedtest agent (Go).
# Build: docker build -t ipmaze-agent ./integrations/speedtest
# =============================================================================

FROM --platform=$BUILDPLATFORM golang:1.27-alpine AS builder
WORKDIR /src
COPY go.mod ./
COPY main.go ./
ARG TARGETOS
ARG TARGETARCH
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH \
    go build -ldflags="-s -w" -trimpath -o /out/ipmaze-agent .

FROM alpine:3.24
# The Ookla speedtest CLI is NOT in this image: it is Ookla's closed-source
# software, licensed for personal, non-commercial use, and we don't
# redistribute it. The agent downloads it from install.speedtest.net on the
# operator's machine, pinned by version and SHA-256 (ooklaVersion /
# ooklaArchives in main.go), and only once the operator has accepted Ookla's
# terms with AGENT_ACCEPT_OOKLA_LICENSE=true.
RUN apk add --no-cache ca-certificates tzdata

RUN addgroup -g 1000 -S agent && adduser -u 1000 -S agent -G agent
WORKDIR /home/agent

COPY --from=builder /out/ipmaze-agent /usr/local/bin/ipmaze-agent

USER 1000

ENV AGENT_INTERVAL_SECONDS=3600 \
    AGENT_LOG_LEVEL=INFO

ENTRYPOINT ["/usr/local/bin/ipmaze-agent"]
