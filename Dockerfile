# Dockerfile per SC CF Browser Server
# Usa l'immagine ufficiale Google Chrome (più affidabile di chromium apt)
# + Xvfb per il bypass Turnstile (puppeteer-real-browser richiede non-headless)

FROM node:20-bookworm-slim

# Installa dipendenze di sistema + Google Chrome + Xvfb
RUN apt-get update && apt-get install -y --no-install-recommends \
    curl gnupg ca-certificates \
    xvfb \
    libnss3 libatk1.0-0 libatk-bridge2.0-0 libcups2 libdrm2 \
    libxkbcommon0 libxcomposite1 libxdamage1 libxfixes3 libxrandr2 \
    libgbm1 libasound2 libpango-1.0-0 libcairo2 libatspi2.0-0 \
    libxshmfence1 libdbus-1-3 libgtk-3-0 \
    fonts-liberation fonts-noto-color-emoji \
    && curl -fsSL https://dl.google.com/linux/direct/google-chrome-stable_current_amd64.deb -o /tmp/chrome.deb \
    && apt-get install -y --no-install-recommends /tmp/chrome.deb \
    && rm /tmp/chrome.deb \
    && rm -rf /var/lib/apt/lists/*

# Verifica che chrome sia installato
RUN google-chrome --version

# Imposta CHROME_PATH per chrome-launcher
ENV CHROME_PATH=/usr/bin/google-chrome
ENV PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=true
ENV PUPPETEER_EXECUTABLE_PATH=/usr/bin/google-chrome
ENV DISPLAY=:99

WORKDIR /app

# Copia package.json e installa dipendenze
COPY package.json ./
RUN npm install --omit=dev && npm cache clean --force

# Copia il codice del server
COPY server.mjs ./

# Railway/Render passano la porta via $PORT
ENV PORT=3001
EXPOSE 3001

# Avvia Xvfb in background, poi il server Node
# Xvfb fornisce un display virtuale così chrome può girare "non-headless"
# (richiesto dal bypass Turnstile di puppeteer-real-browser)
CMD Xvfb :99 -screen 0 1280x720x24 -ac -nolisten tcp & \
    sleep 2 && \
    exec node server.mjs
