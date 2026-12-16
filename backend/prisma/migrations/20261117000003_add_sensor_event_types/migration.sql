-- Sensores do veículo (etapa 4): dois valores novos no tipo de evento.
-- Só acrescenta valores ao enum; não altera tabelas nem dados existentes.

-- AlterEnum
ALTER TYPE "VehicleEventType" ADD VALUE 'ACCESS_SUSPECTED';
ALTER TYPE "VehicleEventType" ADD VALUE 'OBD_SESSION_DETECTED';
