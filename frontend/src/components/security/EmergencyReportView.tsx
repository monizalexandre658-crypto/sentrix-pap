import { useEffect, useState } from "react";
import { mapOverlay } from "../../lib/mapOverlay";
import {
  buildReportRows,
  buildSmsLink,
  describeOwnerEmail,
  formatReportDate,
  reportToText,
} from "../../lib/emergencyReport";
import type { EmergencyReport } from "../../types/vehicle";
import { shareTheftReports } from "../../services/account";

interface EmergencyReportViewProps {
  report: EmergencyReport;
  /** Com o veículo, o relatório de roubo também pode seguir por email (PDF) para o contacto de emergência. */
  vehicleId?: number;
}

type EmailState =
  | { kind: "idle" }
  | { kind: "sending" }
  | { kind: "sent"; to: string | null; owner: string; again: boolean }
  | { kind: "error"; message: string };

export default function EmergencyReportView({ report, vehicleId }: EmergencyReportViewProps) {
  // O local de socorro do relatório (esquadra no roubo, hospital no SOS) fica marcado no mapa,
  // com a distância, para se ver onde fica em relação ao carro depois de fechar o relatório.
  const place = report.nearestPlace.place;
  useEffect(() => {
    if (!place) return;
    mapOverlay.showPlace({
      kind: report.kind === "THEFT" ? "police" : "hospital",
      name: place.name,
      latitude: place.latitude,
      longitude: place.longitude,
      distanceKm: place.distanceKm,
    });
  }, [report.kind, place]);

  const [copied, setCopied] = useState<"yes" | "no" | null>(null);
  const [email, setEmail] = useState<EmailState>({ kind: "idle" });
  const { emergencyPhone, smsText } = report.delivery;
  const emergencyEmail = report.delivery.emergencyEmail ?? null;
  // O dono recebe sempre os PDF; o contacto de emergência também, quando existe.
  const canEmail = report.kind === "THEFT" && vehicleId !== undefined;

  async function sendEmail() {
    if (vehicleId === undefined) return;
    setEmail({ kind: "sending" });
    try {
      const r = await shareTheftReports(vehicleId);
      setEmail({ kind: "sent", to: r.to, owner: r.owner, again: r.status === "ALREADY_SENT" });
    } catch (err) {
      setEmail({ kind: "error", message: err instanceof Error ? err.message : "Não foi possível enviar os relatórios." });
    }
  }

  async function copy() {
    try {
      await navigator.clipboard.writeText(reportToText(report));
      setCopied("yes");
    } catch {
      setCopied("no");
    }
  }

  return (
    <section className="cc-report" aria-label={report.title}>
      <header className="cc-report-header">
        <h3>{report.title}</h3>
        <span>Gerado a {formatReportDate(report.generatedAt)}</span>
      </header>

      <dl className="cc-report-rows">
        {buildReportRows(report).map((row) => (
          <div key={row.label}>
            <dt>{row.label}</dt>
            <dd>
              {row.url ? <a href={row.url} target="_blank" rel="noreferrer">{row.value}</a> : row.value}
              {row.note && <small>{row.note}</small>}
            </dd>
          </div>
        ))}
      </dl>

      <p className="cc-dialog-note">{report.nearestPlace.note}</p>
      <p className="cc-report-delivery" role="status">{describeOwnerEmail(report)}</p>

      <div className="cc-report-actions">
        {emergencyPhone ? (
          <a className="cc-primary-button cc-report-sms" href={buildSmsLink(emergencyPhone, smsText)}>
            Enviar SMS ao contacto de emergência
          </a>
        ) : (
          <p className="cc-dialog-note">Não tem um contacto de emergência registado na conta.</p>
        )}
        {canEmail && (
          <button
            type="button"
            className="cc-primary-button cc-report-email"
            onClick={() => void sendEmail()}
            disabled={email.kind === "sending" || email.kind === "sent"}
          >
            {email.kind === "sending" ? "A preparar os PDF..." : email.kind === "sent" ? "Email enviado" : "Enviar por email (PDF)"}
          </button>
        )}
        <button type="button" className="cc-button" onClick={() => void copy()}>
          {copied === "yes" ? "Relatório copiado" : "Copiar relatório"}
        </button>
      </div>

      {canEmail && email.kind === "idle" && (
        <p className="cc-dialog-note">
          {emergencyEmail
            ? <>O email vai para {emergencyEmail} e para si ({report.delivery.ownerAddress}), com dois PDF: este relatório e o
              relatório verificável (QR) do roubo.</>
            : <>O email vai para si ({report.delivery.ownerAddress}), com dois PDF: este relatório e o relatório verificável
              (QR) do roubo.</>}
        </p>
      )}
      {email.kind === "sent" && (
        <p className="cc-report-delivery" role="status">
          {email.again
            ? `Os relatórios já foram enviados há menos de 2 minutos.`
            : email.to
              ? `Relatórios em PDF em envio para ${email.to} e para si (${email.owner}).`
              : `Relatórios em PDF em envio para si (${email.owner}).`}
        </p>
      )}
      {email.kind === "error" && <p className="cc-field-warning" role="alert">{email.message}</p>}

      {emergencyPhone && (
        <p className="cc-dialog-note">
          O SMS abre na aplicação de mensagens do telemóvel e só segue quando carregar em enviar.
        </p>
      )}
      {copied === "no" && <p className="cc-field-warning" role="alert">Não foi possível copiar neste navegador.</p>}
    </section>
  );
}
