# syntax=docker/dockerfile:1.7

# =============================================================================
# IPMaze speedtest agent (Go).
# Build: docker build -t ipmaze-agent ./agent
# =============================================================================

FROM --platform=$BUILDPLATFORM golang:1.22-alpine AS builder
WORKDIR /src
COPY go.mod ./
COPY main.go ./
ARG TARGETOS
ARG TARGETARCH
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH \
    go build -ldflags="-s -w" -trimpath -o /out/ipmaze-agent .

FROM alpine:3.20
ARG TARGETARCH
RUN apk add --no-cache ca-certificates tzdata curl tar \
 && case "$TARGETARCH" in \
      amd64) ARCH=x86_64 ;; \
      arm64) ARCH=aarch64 ;; \
      *) echo "unsupported arch: $TARGETARCH"; exit 1 ;; \
    esac \
 && curl -fsSL "https://install.speedtest.net/app/cli/ookla-speedtest-1.2.0-linux-${ARCH}.tgz" -o /tmp/st.tgz \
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
