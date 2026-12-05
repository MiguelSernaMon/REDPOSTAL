# ---- Imagen de producción para Coolify ----
FROM node:22-alpine
ENV NODE_ENV=production TZ=America/Bogota PORT=3000
RUN apk add --no-cache tzdata wget
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY src ./src
COPY public ./public
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 CMD wget -qO- http://127.0.0.1:3000/healthz || exit 1
CMD ["node", "src/server.js"]
