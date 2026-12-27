# syntax=docker/dockerfile:1.7

# =============================================================================
# IPMaze position agent (Go, standard library only, #502).
# Build: docker build -t ipmaze-position ./integrations/position
# =============================================================================

FROM --platform=$BUILDPLATFORM golang:1.27-alpine@sha256:8a75a689dd0c842764e6df05ff6d8a06fd2c2824f3668352f747bef28e6b39fa AS builder
WORKDIR /src
COPY go.mod ./
COPY *.go ./
ARG TARGETOS
ARG TARGETARCH
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH \
    go build -ldflags="-s -w" -trimpath -o /out/ipmaze-position .

FROM alpine:3.25@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e
RUN apk add --no-cache ca-certificates tzdata
RUN addgroup -g 1000 -S agent && adduser -u 1000 -S agent -G agent
WORKDIR /home/agent

COPY --from=builder /out/ipmaze-position /usr/local/bin/ipmaze-position
COPY LICENSE /usr/share/licenses/ipmaze/

# Defaults live in the code (main.go loadConfig), not here.
USER 1000

ENTRYPOINT ["/usr/local/bin/ipmaze-position"]
