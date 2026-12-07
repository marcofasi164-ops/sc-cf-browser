# Dockerfile per SC CF Browser Server
# Usa Google Chrome UFFICIALE (non chromium apt) — necessario per il bypass Turnstile
# Base: node:20-bookworm (full, ha tutte le dipendenze di sistema)

FROM node:20-bookworm

# Installa dipendenze di sistema + Google Chrome + Xvfb
RUN apt-get update && apt-get install -y --no-install-recommends \
    curl gnupg ca-certificates wget \
    xvfb \
    libnss3 libatk1.0-0 libatk-bridge2.0-0 libcups2 libdrm2 \
    libxkbcommon0 libxcomposite1 libxdamage1 libxfixes3 libxrandr2 \
    libgbm1 libasound2 libpango-1.0-0 libcairo2 libatspi2.0-0 \
    libxshmfence1 libdbus-1-3 libgtk-3-0 libx11-xcb1 \
    fonts-liberation fonts-noto-color-emoji \
    && wget -q https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb -O /tmp/chrome.deb \
    && apt-get install -y --no-install-recommends /tmp/chrome.deb || apt-get install -yf \
    && rm /tmp/chrome.deb \
    && rm -rf /var/lib/apt/lists/*

# Verifica chrome
RUN google-chrome --version

ENV CHROME_PATH=/usr/bin/google-chrome-stable
ENV PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=true
ENV PUPPETEER_EXECUTABLE_PATH=/usr/bin/google-chrome-stable
ENV DISPLAY=:99

WORKDIR /app

COPY package.json ./
RUN npm install --omit=dev && npm cache clean --force

COPY server.mjs start.sh ./
RUN chmod +x start.sh

ENV PORT=7860
EXPOSE 7860

CMD ["bash", "start.sh"]
