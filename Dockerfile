# =============================================================================
# Netherfield NetBoot container image.
# Node.js runs the web pages; dnsmasq answers network-boot requests; 7-Zip
# reads ISO images; SYSLINUX provides memdisk (x86 only, so it's optional).
# =============================================================================
# Small official Node.js image (Alpine Linux).
FROM node:22-alpine
# The helper programs. "|| true": SYSLINUX doesn't exist for ARM, and that's fine.
RUN apk add --no-cache dnsmasq 7zip && (apk add --no-cache syslinux || true)
# Run the app from /app.
WORKDIR /app
# Copy the application code (see .dockerignore for what's left out).
COPY app/ /app/
# Settings and boot programs (/data); ISO images and extracted files (/library).
RUN mkdir -p /data /library
# Web pages and boot files.
EXPOSE 8086
# Ask the app whether it's healthy every 30 seconds.
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:8086/health || exit 1
# Start the server (it starts dnsmasq itself).
CMD ["node", "server.js"]
