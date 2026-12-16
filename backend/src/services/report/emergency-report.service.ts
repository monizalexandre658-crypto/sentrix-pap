import { prisma } from "../../lib/prisma";
import vehicleLocationRepository from "../../repositories/vehicle-location.repository";
import { getLocationRecentMs, toLocationView } from "../location/location-view";
import { OutboxService } from "../outbox.service";
import { writeAuditSafely } from "../audit.service";
import type { OutboxAttachment } from "../outbox.service";
import { emergencyReportPdf } from "../../lib/report-pdf";
import { findNearestPlace, type NearbyPlace, type PlaceKind } from "./nearby-places.service";

export type EmergencyReportKind = "THEFT" | "SOS";
export type OwnerEmailDelivery = "QUEUED" | "ALREADY_SENT" | "NOT_SENT" | "FAILED";

// Evita vários emails por toques repetidos no SOS.
const SOS_RESEND_AFTER_MS = 2 * 60 * 1000;

const KIND_DETAILS: Record<EmergencyReportKind, { title: string; place: PlaceKind; placeLabel: string; subject: string }> = {
  THEFT: { title: "Relatório de roubo", place: "police", placeLabel: "Esquadra mais próxima", subject: "Relatório de roubo" },
  SOS: { title: "Relatório de SOS", place: "hospital", placeLabel: "Hospital mais próximo", subject: "Relatório de SOS" },
};

export interface EmergencyReport {
  kind: EmergencyReportKind;
  title: string;
  generatedAt: string;
  ownerName: string;
  vehicle: { brand: string; model: string; plate: string };
  deviceSerial: string | null;
  location: {
    status: "CURRENT" | "LAST_KNOWN" | "NONE";
    label: string;
    latitude: number | null;
    longitude: number | null;
    measuredAt: string | null;
    mapUrl: string | null;
  };
  nearestPlace: {
    label: string;
    place: (NearbyPlace & { mapUrl: string }) | null;
    note: string;
  };
  delivery: {
    ownerEmail: OwnerEmailDelivery;
    ownerAddress: string;
    emergencyPhone: string | null;
    // Email do contacto de emergência (recebe os relatórios em PDF quando o dono carrega em enviar).
    emergencyEmail: string | null;
    smsText: string;
  };
}

export class ReportVehicleNotFoundError extends Error {
  constructor() {
    super("Veículo não encontrado.");
    this.name = "ReportVehicleNotFoundError";
  }
}

function mapUrl(latitude: number, longitude: number): string {
  return `https://www.openstreetmap.org/?mlat=${latitude}&mlon=${longitude}#map=16/${latitude}/${longitude}`;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function formatDate(iso: string): string {
  return new Intl.DateTimeFormat("pt-PT", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Lisbon" }).format(new Date(iso));
}

function placeNote(kind: EmergencyReportKind, place: NearbyPlace | null, hasLocation: boolean): string {
  if (!hasLocation) return "Sem localização do veículo, não é possível indicar o local mais próximo.";
  if (!place) return "Não foi possível identificar o local mais próximo neste momento.";
  const contact = kind === "THEFT" ? "Contacte as autoridades diretamente." : "Em perigo, ligue 112.";
  return `Distância em linha reta. Dados do OpenStreetMap, que podem estar incompletos. ${contact}`;
}

function buildSmsText(report: Omit<EmergencyReport, "delivery">): string {
  const intro = report.kind === "SOS" ? `SentriX SOS: ${report.ownerName} pediu ajuda.` : `SentriX: ${report.ownerName} declarou o roubo do veiculo.`;
  const parts = [
    intro,
    `${report.vehicle.brand} ${report.vehicle.model}, ${report.vehicle.plate}.`,
    report.location.mapUrl && report.location.latitude !== null && report.location.longitude !== null
      ? `${report.location.label}: latitude ${report.location.latitude.toFixed(5)}, longitude ${report.location.longitude.toFixed(5)} ${report.location.mapUrl}`
      : "Sem localizacao disponivel.",
  ];
  if (report.nearestPlace.place) {
    const pl = report.nearestPlace.place;
    parts.push(`${report.nearestPlace.label}: ${pl.name} (${pl.latitude.toFixed(5)}, ${pl.longitude.toFixed(5)}).`);
  }
  return parts.join(" ");
}

function buildEmailHtml(report: Omit<EmergencyReport, "delivery">): string {
  const row = (label: string, value: string) =>
    `<tr><th align="left" style="padding:6px 12px 6px 0;color:#5b6472;font-weight:600">${escapeHtml(label)}</th><td style="padding:6px 0">${value}</td></tr>`;
  const link = (url: string, text: string) => `<a href="${escapeHtml(url)}">${escapeHtml(text)}</a>`;

  const { location, nearestPlace, vehicle } = report;
  const hasCoords = location.mapUrl && location.latitude !== null && location.longitude !== null;
  const locationValue = hasCoords
    ? `${link(location.mapUrl!, "abrir no mapa")} (medida a ${escapeHtml(formatDate(location.measuredAt!))})`
    : "Sem localização disponível";
  const placeValue = nearestPlace.place
    ? `${link(nearestPlace.place.mapUrl, nearestPlace.place.name)} (${nearestPlace.place.distanceKm} km)${nearestPlace.place.address ? `<br>${escapeHtml(nearestPlace.place.address)}` : ""}` +
      `<br>Coordenadas: ${nearestPlace.place.latitude.toFixed(5)}, ${nearestPlace.place.longitude.toFixed(5)}`
    : "Não identificado";
  const warning =
    report.kind === "THEFT"
      ? "O SentriX não contacta as autoridades. Contacte-as diretamente."
      : "O SentriX não contacta os serviços de emergência. Em perigo, ligue 112.";

  return `<div style="font-family:Arial,Helvetica,sans-serif;color:#111827;max-width:600px">
<h1 style="font-size:20px;margin:0 0 4px">${escapeHtml(report.title)}</h1>
<p style="margin:0 0 16px;color:#5b6472">Gerado a ${escapeHtml(formatDate(report.generatedAt))}</p>
<table style="border-collapse:collapse;font-size:14px">
${row("Proprietário", escapeHtml(report.ownerName))}
${row("Marca", escapeHtml(vehicle.brand))}
${row("Modelo", escapeHtml(vehicle.model))}
${row("Matrícula", escapeHtml(vehicle.plate))}
${row("Número de série", escapeHtml(report.deviceSerial ?? "Sem dispositivo associado"))}
${row(location.label, locationValue)}
${hasCoords ? row("Latitude", location.latitude!.toFixed(5)) + "\n" + row("Longitude", location.longitude!.toFixed(5)) + "\n" : ""}${row(nearestPlace.label, placeValue)}
</table>
<p style="font-size:13px;color:#5b6472">${escapeHtml(nearestPlace.note)}</p>
<p style="font-size:13px;font-weight:600">${escapeHtml(warning)}</p>
</div>`;
}

// Email para o contacto de emergência: diz quem o indicou e o que aconteceu; o relatório completo vai em PDF.
function buildContactEmailHtml(report: Omit<EmergencyReport, "delivery">): string {
  const name = escapeHtml(report.ownerName), plate = escapeHtml(report.vehicle.plate);
  const what = report.kind === "THEFT"
    ? `declarou o roubo do veículo <strong>${plate}</strong>`
    : `pediu ajuda (SOS) a partir do veículo <strong>${plate}</strong>`;
  const advice = report.kind === "THEFT"
    ? "O SentriX não contacta as autoridades. Se for preciso, contacte " + name + " ou as autoridades diretamente."
    : "O SentriX não contacta os serviços de emergência. Se houver perigo, ligue 112.";
  return `<div style="font-family:Arial,Helvetica,sans-serif;color:#111827;max-width:600px">
<h1 style="font-size:20px;margin:0 0 8px">${escapeHtml(report.title)}</h1>
<p><strong>${name}</strong> indicou-o como contacto de emergência no SentriX e ${what}.</p>
<p>Segue em anexo o relatório em PDF, com a última posição conhecida (com latitude e longitude) e o local de apoio mais próximo.</p>
<p style="font-size:13px;font-weight:600">${advice}</p>
</div>`;
}

export class EmergencyReportService {
  private readonly outbox = new OutboxService();
  // A pesquisa de locais demora: um segundo pedido nesse intervalo ainda não encontraria o registo do primeiro.
  private readonly sosInProgress = new Set<number>();

  // Envia logo que possível; se falhar, o processo periódico do outbox volta a tentar.
  private deliverSoon(): void {
    if (process.env.REPORT_IMMEDIATE_DELIVERY === "off") return;
    void this.outbox.processOutbox().catch((error: unknown) => {
      console.error("[SentriX] Envio imediato do relatório falhou:", error instanceof Error ? error.message : "desconhecido");
    });
  }

  private async sosSentRecently(vehicleId: number): Promise<boolean> {
    const recent = await prisma.auditLog.findFirst({
      where: {
        action: "EMERGENCY_REPORT",
        vehicleId,
        outcome: "QUEUED",
        metadata: { path: ["kind"], equals: "SOS" },
        createdAt: { gte: new Date(Date.now() - SOS_RESEND_AFTER_MS) },
      },
      select: { id: true },
    });
    return recent !== null;
  }

  async generate(kind: EmergencyReportKind, vehicleId: number, userId: number, options: { send: boolean }): Promise<EmergencyReport> {
    if (kind !== "SOS" || !options.send) return this.build(kind, vehicleId, userId, options.send, false);

    const duplicate = this.sosInProgress.has(vehicleId);
    if (duplicate) return this.build(kind, vehicleId, userId, true, true);

    this.sosInProgress.add(vehicleId);
    try {
      return await this.build(kind, vehicleId, userId, true, false);
    } finally {
      this.sosInProgress.delete(vehicleId);
    }
  }

  private async build(
    kind: EmergencyReportKind,
    vehicleId: number,
    userId: number,
    send: boolean,
    alreadyInProgress: boolean,
  ): Promise<EmergencyReport> {
    const vehicle = await prisma.vehicle.findFirst({
      where: { id: vehicleId, userId },
      select: {
        brand: true,
        model: true,
        plate: true,
        device: { select: { serial: true } },
        user: { select: { name: true, email: true, phoneEmergency: true, emergencyEmail: true } },
      },
    });
    if (!vehicle) throw new ReportVehicleNotFoundError();

    const details = KIND_DETAILS[kind];
    const generatedAt = new Date();

    const row = await vehicleLocationRepository.findLatestByVehicleId(vehicleId);
    const view = row ? toLocationView(row, generatedAt) : null;
    const hasPosition = view !== null && Number.isFinite(view.latitude) && Number.isFinite(view.longitude);
    const isCurrent = hasPosition && generatedAt.getTime() - new Date(view.measuredAt).getTime() <= getLocationRecentMs();

    const place = hasPosition ? await findNearestPlace(details.place, view.latitude, view.longitude) : null;

    const base: Omit<EmergencyReport, "delivery"> = {
      kind,
      title: details.title,
      generatedAt: generatedAt.toISOString(),
      ownerName: vehicle.user.name,
      vehicle: { brand: vehicle.brand, model: vehicle.model, plate: vehicle.plate },
      deviceSerial: vehicle.device?.serial ?? null,
      location: hasPosition
        ? {
            status: isCurrent ? "CURRENT" : "LAST_KNOWN",
            label: isCurrent ? "Localização atual" : "Última localização conhecida",
            latitude: view.latitude,
            longitude: view.longitude,
            measuredAt: view.measuredAt,
            mapUrl: mapUrl(view.latitude, view.longitude),
          }
        : { status: "NONE", label: "Localização", latitude: null, longitude: null, measuredAt: null, mapUrl: null },
      nearestPlace: {
        label: details.placeLabel,
        place: place ? { ...place, mapUrl: mapUrl(place.latitude, place.longitude) } : null,
        note: placeNote(kind, place, hasPosition),
      },
    };

    let ownerEmail: OwnerEmailDelivery = "NOT_SENT";
    let contactEmailed = false;
    let withPdf = false;

    if (alreadyInProgress) {
      ownerEmail = "ALREADY_SENT";
    } else if (send) {
      if (kind === "SOS" && (await this.sosSentRecently(vehicleId))) {
        ownerEmail = "ALREADY_SENT";
      } else {
        try {
          // O relatório vai também em PDF, para o dono e para o contacto de emergência.
          // Se o PDF falhar, o email sai na mesma (sem anexo): o aviso não pode ficar à espera do ficheiro.
          let attachments: OutboxAttachment[] = [];
          try {
            const pdf = await emergencyReportPdf(base);
            const safePlate = vehicle.plate.replace(/[^A-Za-z0-9-]/g, "");
            attachments = [{
              filename: `SentriX-relatorio-${kind === "THEFT" ? "roubo" : "sos"}-${safePlate}.pdf`,
              contentType: "application/pdf",
              contentBase64: pdf.toString("base64"),
            }];
          } catch (error) {
            console.error("[SentriX] Não foi possível gerar o PDF do relatório:", error instanceof Error ? error.name : "desconhecido");
          }
          const subject = `SentriX: ${details.subject} - ${vehicle.plate}`;
          await this.outbox.enqueue(userId, null, vehicle.user.email, subject, buildEmailHtml(base), attachments);
          const contact = vehicle.user.emergencyEmail?.trim();
          if (contact && contact.toLowerCase() !== vehicle.user.email.toLowerCase()) {
            await this.outbox.enqueue(
              userId, null, contact,
              `SentriX: ${details.subject} de ${vehicle.user.name} - ${vehicle.plate}`,
              buildContactEmailHtml(base), attachments,
            );
            contactEmailed = true;
          }
          withPdf = attachments.length > 0;
          ownerEmail = "QUEUED";
          this.deliverSoon();
        } catch (error) {
          ownerEmail = "FAILED";
          console.error("[SentriX] Não foi possível colocar o relatório em envio:", error instanceof Error ? error.name : "desconhecido");
        }
      }

      // Só o tipo e o resultado: os dados pessoais e a posição não ficam na auditoria.
      await writeAuditSafely({
        action: "EMERGENCY_REPORT",
        outcome: ownerEmail,
        userId,
        vehicleId,
        metadata: { kind, withPdf, contactEmailed },
      });
    }

    return {
      ...base,
      delivery: {
        ownerEmail,
        ownerAddress: vehicle.user.email,
        emergencyPhone: vehicle.user.phoneEmergency,
        emergencyEmail: vehicle.user.emergencyEmail,
        smsText: buildSmsText(base),
      },
    };
  }
}

export const emergencyReportService = new EmergencyReportService();
