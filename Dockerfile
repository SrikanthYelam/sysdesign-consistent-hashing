# syntax=docker/dockerfile:1

# Stage 1: type-check, test and build the static bundle
FROM node:26-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
# backend/docker-compose.yml sets this, so the page offers the Live cluster mode.
ARG VITE_LIVE_CLUSTER=false
RUN npm test && npm run build

# Stage 2: serve it
FROM nginx:alpine
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=build /app/dist /usr/share/nginx/html
EXPOSE 80
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s CMD wget -qO /dev/null http://127.0.0.1/healthz || exit 1
