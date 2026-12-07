# Dockerfile per SC CF Browser Server
# Base: node:20-bookworm (NOT slim — has more system libs preinstalled)
# Installs chromium + Xvfb via apt

FROM node:20-bookworm

# Installa chromium + Xvfb + dipendenze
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

# Verifica chromium
RUN chromium --version

# Set env vars
ENV CHROME_PATH=/usr/bin/chromium
ENV PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=true
ENV PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium
ENV DISPLAY=:99

WORKDIR /app

COPY package.json ./
RUN npm install --omit=dev && npm cache clean --force

COPY server.mjs start.sh ./
RUN chmod +x start.sh

ENV PORT=3001
EXPOSE 3001

CMD ["bash", "start.sh"]
