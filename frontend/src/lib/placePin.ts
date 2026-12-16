// Pino da esquadra ou do hospital no mapa (o mesmo para o MapLibre e para o Leaflet).
import type { MapPlace } from "./mapOverlay";

const KM = new Intl.NumberFormat("pt-PT", { maximumFractionDigits: 1 });

// Ícones simples: escudo para a esquadra, cruz para o hospital (viewBox 0 0 16 16).
const ICON: Record<MapPlace["kind"], string> = {
  police: "M8 1.5l5.5 2v4c0 3.5-2.4 6-5.5 7-3.1-1-5.5-3.5-5.5-7v-4z",
  hospital: "M6 2h4v4h4v4h-4v4H6v-4H2V6h4z",
};

export function placeLabel(place: MapPlace): string {
  return `${place.kind === "police" ? "Esquadra" : "Hospital"} · ${KM.format(place.distanceKm)} km`;
}

export function placePinHtml(place: MapPlace): string {
  const name = place.name.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c] ?? c);
  return `<span class="cc-place-chip"><svg viewBox="0 0 16 16" aria-hidden="true"><path d="${ICON[place.kind]}"/></svg><span><strong>${placeLabel(place)}</strong><small>${name}</small></span></span><span class="cc-place-stem" aria-hidden="true"></span>`;
}

export function placePinElement(place: MapPlace): HTMLDivElement {
  const element = document.createElement("div");
  element.className = `cc-place-pin cc-place-${place.kind}`;
  element.setAttribute("role", "img");
  element.setAttribute("aria-label", `${placeLabel(place)}: ${place.name}`);
  element.innerHTML = placePinHtml(place);
  return element;
}
