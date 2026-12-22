# Backend-only Dockerfile. The admin console runs in its own container; host
# nginx routes by path. This image ships the Node API + WebSocket on port
# 5000, plus the site's own pages at / (routes/sitePages).
#
# Build context = backend/
#   cd backend
#   docker build -t fx-backend .

FROM node:20-alpine
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=5000

# Prod deps only. `npm ci` strict; falls back to `npm install` if the
# lock file is out of sync (e.g. razorpay was added but lock not committed).
COPY package.json package-lock.json* ./
RUN npm ci --omit=dev || npm install --omit=dev --no-audit --no-fund

COPY src ./src
# Ops/maintenance scripts (engine benchmarks, migrations, etc.).
COPY scripts ./scripts

EXPOSE 5000
CMD ["node", "src/server.js"]
