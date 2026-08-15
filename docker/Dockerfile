# ---------- deps ----------
FROM node:20-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

# ---------- build ----------
FROM node:20-alpine AS build
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npx prisma generate && npm run build

# ---------- production deps ----------
FROM node:20-alpine AS prod-deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY prisma ./prisma
RUN npm ci --omit=dev && npx prisma generate

# ---------- runtime ----------
FROM node:20-alpine AS runtime
RUN apk add --no-cache tini \
 && addgroup -g 1001 nodejs \
 && adduser -S -u 1001 -G nodejs promptly
WORKDIR /app
ENV NODE_ENV=production

COPY --from=prod-deps --chown=promptly:nodejs /app/node_modules ./node_modules
COPY --from=build     --chown=promptly:nodejs /app/dist          ./dist
COPY --from=build     --chown=promptly:nodejs /app/prisma        ./prisma
COPY --chown=promptly:nodejs package.json ./

USER promptly
EXPOSE 8080

# tini reaps zombies and forwards SIGTERM. Without an init, Node runs as PID 1
# and the default signal handling means graceful shutdown never happens.
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "dist/server.js"]

HEALTHCHECK --interval=30s --timeout=3s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://localhost:8080/api/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
