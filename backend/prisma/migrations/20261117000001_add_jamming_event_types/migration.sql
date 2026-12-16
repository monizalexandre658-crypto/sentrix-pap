-- Bloqueio de sinal detetado pelo dispositivo: dois valores novos no tipo de evento.
-- Só acrescenta valores ao enum; não altera tabelas nem dados existentes.

-- AlterEnum
ALTER TYPE "VehicleEventType" ADD VALUE 'JAMMING_SUSPECTED';
ALTER TYPE "VehicleEventType" ADD VALUE 'JAMMING_CLEARED';
