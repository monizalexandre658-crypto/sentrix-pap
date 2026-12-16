-- Fase do dispositivo antes do dono: em stock (shippedAt nulo) ou enviado ao cliente. Associado deduz-se do veículo.
-- Só acrescenta colunas que aceitam nulo: os dispositivos existentes ficam "em stock" ou "associado".
ALTER TABLE "Device" ADD COLUMN "shippedAt" TIMESTAMP(3),
ADD COLUMN "shippedReference" TEXT;
