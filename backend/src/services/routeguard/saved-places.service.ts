// RouteGuard — locais guardados (Casa, Trabalho e outros) na conta do cliente: aparecem em todos os dispositivos.
// A app envia a lista inteira (substitui a anterior): poucos registos, sem conflitos de ordem.
import { prisma } from "../../lib/prisma";
import { ValidationError } from "../../errors/validation-error";

export const MAX_SAVED_PLACES = 10;
const KINDS = new Set(["home", "work", "custom"]);

export interface SavedPlaceInput {
  kind: "home" | "work" | "custom";
  label: string;
  point: { label: string; detail: string | null; latitude: number; longitude: number };
}

const clean = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  const t = v.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  return t ? t.slice(0, max) : null;
};

export function parseSavedPlaces(raw: unknown): SavedPlaceInput[] {
  if (!Array.isArray(raw)) throw new ValidationError("Lista de locais inválida.");
  if (raw.length > MAX_SAVED_PLACES) throw new ValidationError(`No máximo ${MAX_SAVED_PLACES} locais.`);
  const seen = new Set<string>();
  return raw.map((entry) => {
    const e = (entry && typeof entry === "object" ? entry : {}) as Record<string, any>;
    const kind = String(e.kind);
    if (!KINDS.has(kind)) throw new ValidationError("Tipo de local inválido.");
    if (kind !== "custom") {
      if (seen.has(kind)) throw new ValidationError("Só pode haver uma Casa e um Trabalho.");
      seen.add(kind);
    }
    const label = clean(e.label, 30);
    const pointLabel = clean(e.point?.label, 160);
    const latitude = e.point?.latitude;
    const longitude = e.point?.longitude;
    if (!label || !pointLabel) throw new ValidationError("Local sem nome.");
    if (typeof latitude !== "number" || !Number.isFinite(latitude) || Math.abs(latitude) > 90 ||
        typeof longitude !== "number" || !Number.isFinite(longitude) || Math.abs(longitude) > 180) {
      throw new ValidationError("Coordenadas do local inválidas.");
    }
    return {
      kind: kind as SavedPlaceInput["kind"],
      label,
      point: { label: pointLabel, detail: clean(e.point?.detail, 300), latitude: Math.round(latitude * 1e6) / 1e6, longitude: Math.round(longitude * 1e6) / 1e6 },
    };
  });
}

export const savedPlacesService = {
  async list(userId: number) {
    const rows = await prisma.savedPlace.findMany({ where: { userId }, orderBy: [{ position: "asc" }, { id: "asc" }] });
    return rows.map((r) => ({
      id: r.kind === "custom" ? `custom-${r.id}` : r.kind,
      kind: r.kind, label: r.label,
      point: { label: r.pointLabel, detail: r.pointDetail, latitude: r.latitude, longitude: r.longitude },
    }));
  },

  async replace(userId: number, raw: unknown) {
    const places = parseSavedPlaces(raw);
    await prisma.$transaction([
      prisma.savedPlace.deleteMany({ where: { userId } }),
      prisma.savedPlace.createMany({
        data: places.map((p, position) => ({
          userId, kind: p.kind, label: p.label, position,
          pointLabel: p.point.label, pointDetail: p.point.detail, latitude: p.point.latitude, longitude: p.point.longitude,
        })),
      }),
    ]);
    return savedPlacesService.list(userId);
  },
};
