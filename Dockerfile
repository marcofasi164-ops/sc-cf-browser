# Dockerfile per SC CF Browser Server
# Base: Debian slim + Node.js 20 + Chromium + Xvfb
# puppeteer-real-browser needs non-headless chrome with Xvfb for Turnstile bypass

FROM node:20-bookworm-slim

# Install chromium + Xvfb + all chrome dependencies
# Using Debian's chromium package ensures all shared libs are present
RUN apt-get update && apt-get install -y --no-install-recommends \
    chromium \
    xvfb \
    dbus \
    libnss3 \
    libatk1.0-0 \
    libatk-bridge2.0-0 \
    libcups2 \
    libdrm2 \
    libxkbcommon0 \
    libxcomposite1 \
    libxdamage1 \
    libxfixes3 \
    libxrandr2 \
    libgbm1 \
    libasound2 \
    libpango-1.0-0 \
    libcairo2 \
    libatspi2.0-0 \
    libxshmfence1 \
    fonts-liberation \
    fonts-noto-color-emoji \
    && rm -rf /var/lib/apt/lists/*

# Set CHROME_PATH so chrome-launcher finds the binary
ENV CHROME_PATH=/usr/bin/chromium
ENV PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=true
ENV PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium
ENV DISPLAY=:99

WORKDIR /app

# Copy package files and install deps
COPY package.json package-lock.json* ./
RUN npm install --omit=dev && npm cache clean --force

# Copy server code
COPY server.mjs ./

# Expose Railway's port
ENV PORT=3001
EXPOSE 3001

# Start: launch Xvfb in background, then start the Node server
# Xvfb provides a virtual display so chrome can run in "non-headless" mode
# (required for CF Turnstile bypass via puppeteer-real-browser)
CMD Xvfb :99 -screen 0 1280x720x24 -ac -nolisten tcp & \
    sleep 1 && \
    exec node server.mjs
