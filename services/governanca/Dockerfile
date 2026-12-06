# syntax=docker/dockerfile:1
# ---------------------------------------------------------------------------------------------
# cinebridge-governanca
# Build em dois estágios: o estágio "build" compila o TypeScript; a imagem final contém apenas
# as dependências de produção e o JavaScript compilado (menor e mais segura).
# ---------------------------------------------------------------------------------------------

# ---- Estágio 1: compilação -------------------------------------------------------------------
FROM node:18-alpine AS build
WORKDIR /usr/src/app

# Copia só os manifestos primeiro: a camada de dependências fica em cache enquanto não mudarem.
COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json ./
COPY src ./src
RUN npm run build

# ---- Estágio 2: imagem de execução -----------------------------------------------------------
FROM node:18-alpine
ENV NODE_ENV=production
WORKDIR /usr/src/app

# curl é usado pelo healthcheck do Docker Compose (curl -f http://localhost:3004/health)
RUN apk add --no-cache curl

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=build /usr/src/app/dist ./dist

# Roda como root: é o necessário para usar o socket do Docker (escalonamento) e ler os volumes de dados.
USER root

# Porta HTTP do serviço (health, métricas e auditoria)
EXPOSE 3004

# Equivale a "npm start" (node dist/main.js), mas recebe SIGTERM corretamente (encerramento gracioso)
CMD ["node", "dist/main.js"]
