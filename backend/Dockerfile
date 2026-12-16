# SentriX — imagem do backend (API). Construída a partir da pasta backend/.
# Corre com tsx (como em desenvolvimento): o projeto ainda não tem um passo de compilação para JavaScript.
FROM node:24-bookworm-slim

# Bibliotecas do sistema para o @napi-rs/canvas (OCR dos documentos do veículo).
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates fontconfig \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

COPY . .
# Cliente Prisma gerado dentro da imagem (para a plataforma Linux).
# O generate não liga à base de dados; o URL só existe porque a configuração do Prisma o lê.
RUN DATABASE_URL=postgresql://build:build@localhost:5432/build npx prisma generate --config prisma7.config.ts

ENV NODE_ENV=production
EXPOSE 3000
# Utilizador sem privilégios.
RUN useradd --system --uid 10001 sentrix && mkdir -p /app/uploads && chown -R sentrix /app/uploads
USER sentrix
CMD ["npx", "tsx", "src/server.ts"]
