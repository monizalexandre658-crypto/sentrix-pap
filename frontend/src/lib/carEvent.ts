// O que aconteceu ao carro há pouco, para o anel à volta do carro no mapa.
// Só eventos que os sensores medem de facto; nenhum diz de que lado do carro foi (os sensores não sabem),
// por isso o ícone diz "o quê" e nunca "onde".
import type { VehicleEvent } from "../types/vehicle";

export interface CarEventGlyph {
  /** Muda a cada evento novo: o anel pulsa uma vez quando muda. */
  key: string;
  label: string;
  /** Desenho do ícone (viewBox 0 0 16 16, traço). */
  path: string;
}

/** Quanto tempo o ícone fica junto ao carro depois do evento. */
export const CAR_EVENT_WINDOW_MS = 10 * 60_000;

const GLYPHS: Record<string, { label: string; path: string }> = {
  IMPACT: { label: "Pancada", path: "M8 1.5l1.3 4 3.9-1.4-2.3 3.4 3.6 1.8-4 .6.5 4.1L8 11l-3 3 .5-4.1-4-.6 3.6-1.8-2.3-3.4 3.9 1.4z" },
  TILT: { label: "Carro inclinado", path: "M1.5 13.5h13M2.5 13.5l11-6M10 13.5a3.5 3.5 0 0 0-.9-2.4" },
  MOTION: { label: "Carro a ser deslocado", path: "M1.5 8h10M8.5 4.5L12 8l-3.5 3.5M14.5 3v10" },
  TOW: { label: "Possível reboque", path: "M1.5 11.5l5-6h4M6.5 5.5v6M10.5 5.5l4 6M3 13.5h11" },
  ACCESS_SUSPECTED: { label: "Porta aberta", path: "M4 1.5h8v13H4zM4 14.5L1.5 13V3L4 1.5M10 8.5v.01" },
  IGNITION_ON: { label: "Ignição ligada", path: "M6 10a3 3 0 1 1 0-.01M8.2 7.8L14 2M11.5 4.5L13 6" },
  IGNITION_WITHOUT_KEY: { label: "Ignição sem a chave do telemóvel", path: "M6 10a3 3 0 1 1 0-.01M8.2 7.8L14 2M2 2l12 12" },
  MOVING_WITHOUT_KEY: { label: "Em andamento sem a chave", path: "M1.5 8h10M8.5 4.5L12 8l-3.5 3.5M2 2l12 12" },
  TAMPER_DETECTED: { label: "Caixa do dispositivo aberta", path: "M2 7h12v7.5H2zM2 7l2.5-4h7L14 7M8 9.5v2" },
  JAMMING_SUSPECTED: { label: "Possível bloqueador de sinal", path: "M3 10a7 7 0 0 1 10 0M5.5 12.5a3.5 3.5 0 0 1 5 0M2 2l12 12" },
  POWER_LOST: { label: "Alimentação cortada", path: "M1.5 5h11v6h-11zM12.5 7h2v2M5 6.5l2 3h-2l2 3" },
  GEOFENCE_EXIT: { label: "Saiu da zona", path: "M8 14.5a6.5 6.5 0 1 1 6.5-6.5M10 10l4.5 4.5M11 14.5h3.5V11" },
};

/** O evento mais recente que merece ícone, se aconteceu há menos de 10 minutos. */
export function latestCarEvent(events: VehicleEvent[], nowMs: number): CarEventGlyph | null {
  for (const event of events) {
    const at = Date.parse(event.occurredAt);
    if (!Number.isFinite(at) || nowMs - at > CAR_EVENT_WINDOW_MS) continue;
    const kind = event.type === "MOVEMENT_DETECTED" ? String(event.metadata?.kind ?? "MOTION") : event.type;
    const glyph = GLYPHS[kind];
    if (glyph) return { key: `${event.id}`, ...glyph };
  }
  return null;
}

/** Marcação do anel e do ícone; o carro vai dentro (com a máscara própria, que cortaria o anel). */
export function carPinHtml(state: string, glyph: CarEventGlyph | null): string {
  const icon = glyph
    ? `<span class="cc-car-event" title="${glyph.label}"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="${glyph.path}"/></svg></span>`
    : "";
  return `<span class="cc-car-ring" aria-hidden="true"></span><div class="cc-maplibre-marker" data-state="${state}"></div>${icon}`;
}

/** Atualiza o marcador já no mapa; o anel pulsa uma vez quando chega um evento novo. */
export function applyCarPin(pin: HTMLElement, state: string, glyph: CarEventGlyph | null) {
  const previous = pin.dataset.eventKey ?? "";
  const next = glyph?.key ?? "";
  const car = pin.querySelector<HTMLElement>(".cc-maplibre-marker");
  if (!car || previous !== next) {
    pin.innerHTML = carPinHtml(state, glyph);
    pin.dataset.eventKey = next;
    if (next) {
      // Recomeça a animação: tirar a classe, forçar o cálculo e voltar a pôr.
      pin.classList.remove("is-pulsing");
      void pin.offsetWidth;
      pin.classList.add("is-pulsing");
    }
  } else {
    car.dataset.state = state;
  }
  pin.setAttribute("aria-label", `${state === "recent" ? "Posição recente do veículo" : "Última posição conhecida do veículo"}${glyph ? `. ${glyph.label}` : ""}`);
}
