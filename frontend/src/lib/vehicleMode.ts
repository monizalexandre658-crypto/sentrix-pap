// Motor de modos — lógica pura da aplicação (testada em tests/lib.test.ts).
// As regras são as do servidor (backend/src/services/mode/vehicle-mode.service.ts): aqui só se prepara o
// pedido e se descreve o estado. O servidor valida tudo de novo.
import type { ModeZone, VehicleModeName, VehicleModeView } from "../types/vehicle";

export const MODE_INFO: Record<VehicleModeName, { label: string; summary: string }> = {
  PROTECTED: {
    label: "Protegido",
    summary: "Estacionado e vigiado. Alerta a movimento e a ignição; relatório de saúde de hora a hora.",
  },
  WORKSHOP: {
    label: "Oficina",
    summary: "Outra pessoa pode conduzir sem alertas de movimento nem de ignição, até ao fim do prazo. Pede o PIN.",
  },
  LONG_ABSENCE: {
    label: "Ausência longa",
    summary: "Férias ou hospital: vigilância mais apertada, com relatório de saúde a cada 30 minutos.",
  },
};

export const WORKSHOP_DURATIONS = [
  { minutes: 10, label: "10 minutos" },
  { minutes: 15, label: "15 minutos" },
  { minutes: 20, label: "20 minutos" },
  { minutes: 30, label: "30 minutos" },
  { minutes: 40, label: "40 minutos" },
  { minutes: 60, label: "1 hora" },
  { minutes: 4 * 60, label: "4 horas" },
  { minutes: 8 * 60, label: "8 horas" },
  { minutes: 24 * 60, label: "1 dia" },
  { minutes: 3 * 24 * 60, label: "3 dias" },
  { minutes: 7 * 24 * 60, label: "7 dias" },
] as const;

export const ABSENCE_DURATIONS = [
  { minutes: null, label: "Até eu mudar" },
  { minutes: 3 * 24 * 60, label: "3 dias" },
  { minutes: 7 * 24 * 60, label: "7 dias" },
  { minutes: 14 * 24 * 60, label: "14 dias" },
  { minutes: 30 * 24 * 60, label: "30 dias" },
] as const;

export const ZONE_RADII = [300, 1000, 5000] as const;

export function formatRadius(m: number): string {
  return m >= 1000 ? `${(m / 1000).toLocaleString("pt-PT")} km` : `${m} m`;
}

/** Baixar a proteção pede o PIN (só a Oficina). */
export function modeNeedsPin(mode: VehicleModeName): boolean {
  return mode === "WORKSHOP";
}

export interface ModeForm {
  mode: VehicleModeName;
  durationMin: number | null;
  useZone: boolean;
  radiusM: number;
  pin: string;
}

export interface ModeRequestBody {
  mode: VehicleModeName;
  durationMin?: number;
  zone?: ModeZone;
  pin?: string;
}

/**
 * Pedido para o servidor, ou a razão por que ainda não pode ser enviado.
 * A zona é centrada na última posição conhecida do veículo.
 */
export function buildModeRequest(
  form: ModeForm,
  center: { latitude: number; longitude: number } | null,
): { ok: true; body: ModeRequestBody } | { ok: false; message: string } {
  const body: ModeRequestBody = { mode: form.mode };
  if (form.mode === "WORKSHOP") {
    if (form.durationMin === null) return { ok: false, message: "Escolha a duração do modo Oficina." };
    body.durationMin = form.durationMin;
    if (form.useZone) {
      if (!center) return { ok: false, message: "Sem posição conhecida do veículo: não é possível definir a zona." };
      body.zone = { latitude: center.latitude, longitude: center.longitude, radiusM: form.radiusM };
    }
  } else if (form.mode === "LONG_ABSENCE" && form.durationMin !== null) {
    body.durationMin = form.durationMin;
  }
  if (modeNeedsPin(form.mode)) {
    if (!/^\d{6}$/.test(form.pin)) return { ok: false, message: "Escreva o PIN de 6 dígitos." };
    body.pin = form.pin;
  }
  return { ok: true, body };
}

function formatShort(iso: string): string {
  return new Intl.DateTimeFormat("pt-PT", { dateStyle: "short", timeStyle: "short" }).format(new Date(iso));
}

// Cor do botão: Protegido verde (seguro), Ausência longa azul, Oficina âmbar (proteção baixada),
// amarelo de aviso só fora da zona da oficina. "À espera do dispositivo" não muda a cor (vai em `pending`).
export type ModeTone = "ok" | "info" | "workshop" | "warning";

/** Texto curto do botão e linha de estado do diálogo. */
export function describeMode(view: VehicleModeView, nowMs: number): { chip: string; detail: string; tone: ModeTone; pending: boolean } {
  const label = MODE_INFO[view.mode].label;
  const parts: string[] = [];
  if (view.expiresAt) {
    const left = Date.parse(view.expiresAt) - nowMs;
    parts.push(left > 0 ? `até ${formatShort(view.expiresAt)}` : "prazo terminado, a voltar a Protegido");
  }
  if (view.zone) parts.push(`zona de ${formatRadius(view.zone.radiusM)}${view.zoneOutside ? " (fora da zona)" : ""}`);
  parts.push(view.device.inSync ? "aplicado no dispositivo" : "à espera do dispositivo");
  let tone: ModeTone = view.mode === "PROTECTED" ? "ok" : view.mode === "WORKSHOP" ? "workshop" : "info";
  if (view.zoneOutside) tone = "warning";
  return { chip: `Modo: ${label}`, detail: parts.join(" · "), tone, pending: !view.device.inSync };
}
