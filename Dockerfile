FROM node:22-alpine AS builder
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY tsconfig*.json vite.config.ts ./
COPY src ./src
RUN npm run build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
ENV CMON_DATA_DIR=/app/data
COPY package*.json ./
RUN npm ci --omit=dev
COPY --from=builder /app/dist ./dist
COPY assets ./assets
EXPOSE 18688
VOLUME ["/app/data"]
CMD ["node", "--no-warnings=ExperimentalWarning", "dist/server/server/cli.js", "serve", "--host", "0.0.0.0", "--port", "18688"]
