-- Caixa negra verificável: selos dos eventos em cadeia de hashes e relatórios de ocorrência assinados.
-- Cria duas tabelas novas e vazias; não altera nem apaga dados existentes.

-- CreateTable
CREATE TABLE "EventSeal" (
    "id" SERIAL NOT NULL,
    "vehicleId" INTEGER NOT NULL,
    "seq" INTEGER NOT NULL,
    "eventId" INTEGER NOT NULL,
    "prevHash" TEXT NOT NULL,
    "hash" TEXT NOT NULL,
    "sealedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "EventSeal_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "OccurrenceReport" (
    "id" SERIAL NOT NULL,
    "token" TEXT NOT NULL,
    "vehicleId" INTEGER NOT NULL,
    "userId" INTEGER NOT NULL,
    "periodStart" TIMESTAMP(3) NOT NULL,
    "periodEnd" TIMESTAMP(3) NOT NULL,
    "fromSeq" INTEGER NOT NULL,
    "toSeq" INTEGER NOT NULL,
    "prevHash" TEXT NOT NULL,
    "headHash" TEXT NOT NULL,
    "signature" TEXT NOT NULL,
    "signerKeyId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revokedAt" TIMESTAMP(3),

    CONSTRAINT "OccurrenceReport_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "EventSeal_eventId_key" ON "EventSeal"("eventId");

-- CreateIndex
CREATE UNIQUE INDEX "EventSeal_vehicleId_seq_key" ON "EventSeal"("vehicleId", "seq");

-- CreateIndex
CREATE UNIQUE INDEX "OccurrenceReport_token_key" ON "OccurrenceReport"("token");

-- CreateIndex
CREATE INDEX "OccurrenceReport_vehicleId_idx" ON "OccurrenceReport"("vehicleId");

-- AddForeignKey
ALTER TABLE "EventSeal" ADD CONSTRAINT "EventSeal_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "Vehicle"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OccurrenceReport" ADD CONSTRAINT "OccurrenceReport_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "Vehicle"("id") ON DELETE CASCADE ON UPDATE CASCADE;
