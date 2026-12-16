import type { EmergencyReport } from "../types/vehicle.ts";

export function formatReportDate(iso: string): string {
  return new Intl.DateTimeFormat("pt-PT", { dateStyle: "short", timeStyle: "short" }).format(new Date(iso));
}

export interface ReportRow {
  label: string;
  value: string;
  url?: string;
  note?: string;
}

export function buildReportRows(report: EmergencyReport): ReportRow[] {
  const { location, nearestPlace, vehicle } = report;

  const hasCoords = location.mapUrl && location.measuredAt && location.latitude !== null && location.longitude !== null;
  return [
    { label: "Proprietário", value: report.ownerName },
    { label: "Marca", value: vehicle.brand },
    { label: "Modelo", value: vehicle.model },
    { label: "Matrícula", value: vehicle.plate },
    { label: "Número de série", value: report.deviceSerial ?? "Sem dispositivo associado" },
    hasCoords
      ? {
          label: location.label,
          value: "Abrir no mapa",
          url: location.mapUrl!,
          note: `Medida a ${formatReportDate(location.measuredAt!)}`,
        }
      : { label: location.label, value: "Sem localização disponível" },
    // Coordenadas em linhas próprias: é o que se dita ao 112 ou à polícia.
    ...(hasCoords
      ? [
          { label: "Latitude", value: Number(location.latitude).toFixed(5) },
          { label: "Longitude", value: Number(location.longitude).toFixed(5) },
        ]
      : []),
    nearestPlace.place
      ? {
          label: nearestPlace.label,
          value: nearestPlace.place.name,
          url: nearestPlace.place.mapUrl,
          note: `${nearestPlace.place.distanceKm} km · ${Number(nearestPlace.place.latitude).toFixed(5)}, ${Number(nearestPlace.place.longitude).toFixed(5)}`,
        }
      : { label: nearestPlace.label, value: "Não identificado" },
  ];
}

export function reportToText(report: EmergencyReport): string {
  const lines = buildReportRows(report).map((row) => {
    const note = row.note ? ` (${row.note})` : "";
    const url = row.url ? ` ${row.url}` : "";
    return `${row.label}: ${row.value}${note}${url}`;
  });
  return [report.title, `Gerado a ${formatReportDate(report.generatedAt)}`, ...lines, report.nearestPlace.note].join("\n");
}

// Abre a aplicação de mensagens já preenchida; quem envia é a própria pessoa. Esta forma funciona no iPhone e no Android.
export function buildSmsLink(phone: string, text: string): string {
  return `sms:${phone.replace(/[^\d+]/g, "")}?&body=${encodeURIComponent(text)}`;
}

export function describeOwnerEmail(report: EmergencyReport): string {
  const { ownerEmail, ownerAddress } = report.delivery;
  switch (ownerEmail) {
    case "QUEUED":
      return `Relatório em envio para ${ownerAddress}.`;
    case "ALREADY_SENT":
      return `O relatório foi colocado em envio há poucos minutos para ${ownerAddress}.`;
    case "FAILED":
      return "Não foi possível enviar o relatório por email. Copie-o e guarde-o.";
    default:
      return `O email deste relatório foi colocado em envio para ${ownerAddress} quando o roubo foi declarado.`;
  }
}
