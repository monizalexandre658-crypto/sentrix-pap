import type { Request, Response } from "express";
import { AdminError } from "../services/admin/admin.service";
import { bookingOrders } from "../services/admin/booking-orders.service";
import { subscriptions } from "../services/subscription/subscription.service";
import { BookingError, bookings } from "../services/bookings/bookings.service";

// F7 — marcação online da instalação: o cliente pede (app) e a administração confirma ou recusa.
const positiveInt = (raw: unknown) => {
  const n = Number(raw);
  return Number.isInteger(n) && n > 0 ? n : null;
};

function fail(res: Response, error: unknown, label: string) {
  // Ao confirmar, os erros da tarefa de instalação (série, técnico…) chegam como AdminError.
  if (error instanceof BookingError || error instanceof AdminError) {
    return res.status(error.status).json({ success: false, code: error.code, message: error.message });
  }
  console.error(`[SentriX Marcações] ${label}:`, error instanceof Error ? error.message : "desconhecido");
  return res.status(500).json({ success: false, message: "Ocorreu um erro inesperado. Tente novamente mais tarde." });
}

function actorOf(req: Request): { userId: number; role: "ADMIN" | "INSTALLER" } {
  return { userId: req.user!.userId, role: req.user!.role === "ADMIN" ? "ADMIN" : "INSTALLER" };
}

export const bookingsController = {
  async slots(_req: Request, res: Response) {
    try {
      res.setHeader("Cache-Control", "no-store");
      return res.json({ success: true, ...(await bookings.slots()) });
    } catch (error) { return fail(res, error, "slots"); }
  },

  async create(req: Request, res: Response) {
    try {
      return res.status(201).json({ success: true, ...(await bookings.create(req.user!.userId, req.body ?? {})) });
    } catch (error) { return fail(res, error, "create"); }
  },

  async list(req: Request, res: Response) {
    try {
      return res.json({ success: true, bookings: await bookings.list(req.user!.userId) });
    } catch (error) { return fail(res, error, "list"); }
  },

  async cancel(req: Request, res: Response) {
    try {
      const id = positiveInt(req.params.id);
      if (!id) return res.status(400).json({ success: false, message: "Pedido inválido." });
      await bookings.cancel(req.user!.userId, id);
      return res.json({ success: true });
    } catch (error) { return fail(res, error, "cancel"); }
  },

  async remove(req: Request, res: Response) {
    try {
      const id = positiveInt(req.params.id);
      if (!id) return res.status(400).json({ success: false, message: "Pedido inválido." });
      await bookings.remove(req.user!.userId, id);
      return res.json({ success: true });
    } catch (error) { return fail(res, error, "remove"); }
  },

  async uploadProof(req: Request, res: Response) {
    try {
      const id = positiveInt(req.params.id);
      if (!id) return res.status(400).json({ success: false, message: "Pedido inválido." });
      await bookings.uploadProof(req.user!.userId, id, req.body, req.query.method);
      return res.json({ success: true });
    } catch (error) { return fail(res, error, "uploadProof"); }
  },

  // Anuidade de um veículo do cliente e comprovativo da renovação.
  async subscription(req: Request, res: Response) {
    try {
      const id = positiveInt(req.params.id);
      if (!id) return res.status(400).json({ success: false, message: "Veículo inválido." });
      return res.json({ success: true, subscription: await subscriptions.forOwner(req.user!.userId, id) });
    } catch (error) { return fail(res, error, "subscription"); }
  },

  async paymentDetails(_req: Request, res: Response) {
    try {
      res.setHeader("Cache-Control", "private, no-store");
      return res.json({ success: true, details: await bookingOrders.paymentDetails() });
    } catch (error) { return fail(res, error, "paymentDetails"); }
  },

  async subscriptionProof(req: Request, res: Response) {
    try {
      const id = positiveInt(req.params.id);
      const s = id ? await subscriptions.forOwner(req.user!.userId, id) : null;
      if (!s?.order) return res.status(404).json({ success: false, message: "Não há nenhuma renovação por pagar." });
      await bookingOrders.uploadProof(req.user!.userId, s.order.id, req.body, req.query.method);
      return res.json({ success: true });
    } catch (error) { return fail(res, error, "subscriptionProof"); }
  },

  async technicianPhoto(req: Request, res: Response) {
    try {
      const id = positiveInt(req.params.id);
      if (!id) return res.status(400).json({ success: false, message: "Pedido inválido." });
      const photo = await bookings.technicianPhoto(req.user!.userId, id);
      if (!photo) return res.status(404).json({ success: false, message: "Sem foto." });
      res.setHeader("Content-Type", photo.mime);
      res.setHeader("Cache-Control", "private, no-store");
      res.setHeader("X-Content-Type-Options", "nosniff");
      return res.send(photo.data);
    } catch (error) { return fail(res, error, "technicianPhoto"); }
  },

  // ── Administração ──
  async adminList(req: Request, res: Response) {
    try {
      return res.json({ success: true, ...(await bookings.adminList({ status: req.query.status })) });
    } catch (error) { return fail(res, error, "adminList"); }
  },

  async confirm(req: Request, res: Response) {
    try {
      const id = positiveInt(req.params.id);
      if (!id) return res.status(400).json({ success: false, message: "Pedido inválido." });
      return res.json({ success: true, ...(await bookings.confirm(actorOf(req), id, req.body ?? {})) });
    } catch (error) { return fail(res, error, "confirm"); }
  },

  async decline(req: Request, res: Response) {
    try {
      const id = positiveInt(req.params.id);
      if (!id) return res.status(400).json({ success: false, message: "Pedido inválido." });
      await bookings.decline(actorOf(req), id, (req.body ?? {}).reason);
      return res.json({ success: true });
    } catch (error) { return fail(res, error, "decline"); }
  },
};
