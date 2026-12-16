// F7 — marcação online da instalação (pagamento na instalação), lado do cliente.
import { API_URL, TOKEN_KEY, apiFetch } from "./api";

export type BookingStatus = "REQUESTED" | "CONFIRMED" | "DECLINED" | "CANCELLED";

export interface BookingSlot { start: string; end: string }
export interface BookingDay { date: string; slots: BookingSlot[] }

export interface PayableOrder {
  number: string; totalCents: number; paymentMethod: string | null; paidAt: string | null; cancelledAt: string | null; proofUploadedAt: string | null;
}

export interface Booking {
  id: number; number: string; status: BookingStatus; slotStart: string; slotEnd: string;
  /** Pedido terminado (cancelado, recusado ou com a instalação fechada): o cliente pode eliminá-lo da lista. */
  canRemove: boolean;
  plate: string; brand: string; model: string; address: string; postalCode: string; locality: string; phone: string; notes: string | null;
  /** Preço mostrado quando pediu (cêntimos, IVA incluído); null se ainda não havia preços. */
  quotedCents: number | null;
  /** Encomenda criada quando a SentriX confirma a marcação. */
  order: PayableOrder | null;
  /** Anuidade a partir do 2.º ano que viu ao pedir (null = sem anuidade). */
  quotedAnnualCents: number | null;
  paymentMethod: string; createdAt: string; decidedAt: string | null; declineReason: string | null; cancelledAt: string | null;
  installation: {
    number: string; status: "ASSIGNED" | "ACCEPTED" | "IN_PROGRESS" | "COMPLETED" | "CANCELLED";
    scheduledStart: string | null; scheduledEnd: string | null; completedAt: string | null;
    technicianFirstName: string | null; technicianHasPhoto: boolean;
  } | null;
}

export interface NewBooking {
  slotStart: string; plate: string; brand: string; model: string; address: string; postalCode: string; locality: string;
  phone: string; notes?: string;
  /** Total que o cliente viu: se o preço mudou entretanto, o servidor avisa em vez de aceitar. */
  totalCents?: number;
  annualCents?: number;
}

export interface BookingPrices { deviceCents: number; installationCents: number; annualCents: number | null }
export const PAYMENT_METHODS = ["MB WAY", "Multibanco", "Transferência bancária"] as const;
const EUR = new Intl.NumberFormat("pt-PT", { style: "currency", currency: "EUR" });
export const euros = (cents: number) => EUR.format(cents / 100);

export async function bookingSlots(): Promise<{ days: BookingDay[]; prices: BookingPrices | null }> {
  return apiFetch("/api/bookings/slots");
}

export async function listBookings(): Promise<Booking[]> {
  return (await apiFetch("/api/bookings")).bookings;
}

export async function createBooking(body: NewBooking): Promise<{ id: number; number: string }> {
  return apiFetch("/api/bookings", { method: "POST", body: JSON.stringify(body) });
}

export async function cancelBooking(id: number): Promise<void> {
  await apiFetch(`/api/bookings/${id}/cancel`, { method: "POST", body: "{}" });
}

/** Para onde pagar (null se a SentriX ainda não o definiu). */
export interface PaymentDetails { iban: string | null; ibanHolder: string | null; mbwayPhone: string | null }
export async function paymentDetails(): Promise<PaymentDetails | null> {
  return (await apiFetch("/api/payment-details")).details;
}

/** Envia (ou substitui) o comprovativo do pagamento: imagem ou PDF até 5 MB. */
export const uploadPaymentProof = (id: number, file: File, method: string) => sendProof(`/api/bookings/${id}/payment-proof`, file, method);
export const uploadSubscriptionProof = (vehicleId: number, file: File, method: string) =>
  sendProof(`/api/subscriptions/${vehicleId}/payment-proof`, file, method);

export interface VehicleSubscription {
  state: "ACTIVE" | "RENEWING" | "GRACE" | "LIMITED"; annualCents: number; startedAt: string; paidUntil: string;
  /** A partir daqui o histórico e os relatórios novos ficam limitados. */
  limitedFrom: string; cancelled: boolean; order: PayableOrder | null;
}
export async function vehicleSubscription(vehicleId: number): Promise<VehicleSubscription | null> {
  return (await apiFetch(`/api/subscriptions/${vehicleId}`)).subscription;
}

async function sendProof(path: string, file: File, method: string): Promise<void> {
  let token: string | null = null;
  try { token = localStorage.getItem(TOKEN_KEY); } catch { token = null; }
  if (!token) throw new Error("A sessão expirou. Inicie sessão novamente.");
  const response = await fetch(`${API_URL}${path}?method=${encodeURIComponent(method)}`, {
    method: "PUT", headers: { Authorization: `Bearer ${token}`, "Content-Type": file.type }, body: file,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(response.status === 413 ? "O ficheiro é demasiado grande (máximo 5 MB)." : data.message || "Não foi possível enviar o comprovativo.");
}

/** Elimina o pedido da lista do cliente (a SentriX guarda o registo). */
export async function removeBooking(id: number): Promise<void> {
  await apiFetch(`/api/bookings/${id}`, { method: "DELETE" });
}

/** Foto do técnico de uma marcação confirmada. Quem chama liberta o URL local. */
export async function technicianPhotoUrl(id: number): Promise<string | null> {
  let token: string | null = null;
  try { token = localStorage.getItem(TOKEN_KEY); } catch { token = null; }
  if (!token) return null;
  const response = await fetch(`${API_URL}/api/bookings/${id}/technician-photo`, { headers: { Authorization: `Bearer ${token}` }, cache: "no-store" });
  if (!response.ok) return null;
  return URL.createObjectURL(await response.blob());
}

const TZ = "Europe/Lisbon";
export const DAY_LABEL = new Intl.DateTimeFormat("pt-PT", { weekday: "short", day: "numeric", month: "short", timeZone: TZ });
export const DAY_LONG = new Intl.DateTimeFormat("pt-PT", { weekday: "long", day: "numeric", month: "long", timeZone: TZ });
export const HOUR = new Intl.DateTimeFormat("pt-PT", { hour: "2-digit", minute: "2-digit", timeZone: TZ });

export function describeSlot(start: string, end: string | null): string {
  const s = new Date(start);
  return end ? `${DAY_LONG.format(s)}, ${HOUR.format(s)}–${HOUR.format(new Date(end))}` : `${DAY_LONG.format(s)}, ${HOUR.format(s)}`;
}
