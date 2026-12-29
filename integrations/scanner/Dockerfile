# syntax=docker/dockerfile:1.7

# =============================================================================
# IPMaze network scanner (Go, standard library only, #595).
# Build: docker build -t ipmaze-scanner ./integrations/scanner
# =============================================================================

FROM --platform=$BUILDPLATFORM golang:1.27-alpine@sha256:8a75a689dd0c842764e6df05ff6d8a06fd2c2824f3668352f747bef28e6b39fa AS builder
WORKDIR /src
COPY go.mod ./
COPY *.go ./
ARG TARGETOS
ARG TARGETARCH
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH \
    go build -ldflags="-s -w" -trimpath -o /out/ipmaze-scanner .

# What the runtime image gets ready made, so that the tools stay out of it.
# Nothing here depends on the architecture, so it needs no emulation.
FROM --platform=$BUILDPLATFORM alpine:3.25@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e AS prepare
RUN apk add --no-cache hwdata-net libcap spdx-licenses-text
COPY --from=builder /out/ipmaze-scanner /out/ipmaze-scanner
# Raw sockets for uid 1000: the capability is on the file.
RUN setcap cap_net_raw=ep /out/ipmaze-scanner
# Who made a network card: only the lines the scanner reads, 1.6 MB of the
# package's 8. Never fetched from the IEEE, which refuses automated clients.
RUN mkdir -p /out/data /out/licenses/hwdata \
 && grep '(hex)' /usr/share/hwdata/oui.txt > /out/data/oui.txt \
 && cp /usr/share/spdx/text/GPL-2.0-or-later.txt /out/licenses/hwdata/LICENSE

FROM alpine:3.25@sha256:deacde40308b959536d03736c06b3d40e090189155a25fe244ec5c606cf9dc2e
RUN apk add --no-cache ca-certificates tzdata
RUN addgroup -g 1000 -S agent && adduser -u 1000 -S agent -G agent
WORKDIR /home/agent

COPY --from=prepare /out/ipmaze-scanner /usr/local/bin/ipmaze-scanner
COPY --from=prepare /out/data/ /usr/share/ipmaze-scanner/
COPY --from=prepare /out/licenses/ /usr/share/licenses/
COPY LICENSE /usr/share/licenses/ipmaze/

# Defaults live in the code (config.go loadConfig), not here.
USER 1000

ENTRYPOINT ["/usr/local/bin/ipmaze-scanner"]
