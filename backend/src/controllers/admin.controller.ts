import type { Request, Response } from "express";
import { serviceVisits } from "../services/device-health/service-visits.service";
import { AdminError, adminService } from "../services/admin/admin.service";
import { fleetService } from "../services/admin/fleet.service";
import { deviceDetailService } from "../services/admin/device-detail.service";
import { insightsService } from "../services/admin/insights.service";
import { incidentsService } from "../services/admin/incidents.service";
import { vehicleAdminService } from "../services/admin/vehicle-admin.service";
import { diagnosticsService } from "../services/admin/diagnostics.service";
import { installationsService } from "../services/admin/installations.service";
import { installationTasks } from "../services/admin/installation-tasks.service";
import { staffPhotos } from "../services/admin/staff-photo.service";
import { ordersService, PAYMENT_METHODS } from "../services/admin/orders.service";
import { bookingOrders } from "../services/admin/booking-orders.service";
import { subscriptions } from "../services/subscription/subscription.service";
import { renderDocumentPdf } from "../services/documents/customer-documents.service";
import { routeGuardService } from "../services/routeguard/routeguard.service";
import { ROUTEGUARD_ATTRIBUTION, RouteGuardError } from "../services/routeguard/route-provider.service";
import { adminSession } from "../services/admin/admin-session.service";
import { staffLogin, staffLoginMfa } from "../services/admin/admin-auth.service";
import { adminMfa } from "../services/admin/admin-mfa.service";
import { installerAccounts } from "../services/admin/installer-accounts.service";
import { bearerToken } from "../middlewares/admin.middleware";
import { prisma } from "../lib/prisma";
import { PinService, PinCheckUnavailableError } from "../services/pin.service";
import { ValidationError } from "../errors/validation-error";
import { writeAuditSafely } from "../services/audit.service";

const pinService = new PinService();

function idParam(req: Request): number | null {
  const n = Number(req.params.id);
  return Number.isInteger(n) && n > 0 ? n : null;
}

function actorOf(req: Request): { userId: number; role: "ADMIN" | "INSTALLER" } {
  return { userId: req.user!.userId, role: req.user!.role === "ADMIN" ? "ADMIN" : "INSTALLER" };
}

function fail(res: Response, error: unknown, where: string) {
  if (error instanceof AdminError) {
    return res.status(error.status).json({ success: false, code: error.code, message: error.message });
  }
  console.error(`[SentriX Admin] Erro em ${where}:`, error instanceof Error ? error.message : String(error));
  return res.status(500).json({ success: false, message: "Ocorreu um erro ao processar o pedido." });
}

// Toda a ação que altera dados exige o PIN do administrador, além da sessão.
async function confirmPin(req: Request, res: Response, operation: string): Promise<boolean> {
  const adminId = req.user!.userId;
  const pin = (req.body ?? {}).pin;
  try {
    await pinService.verifyPin(adminId, typeof pin === "string" ? pin : "");
    return true;
  } catch (error) {
    if (error instanceof PinCheckUnavailableError) {
      res.status(503).json({ success: false, code: "PIN_CHECK_UNAVAILABLE", message: "Serviço temporariamente indisponível. Tente novamente mais tarde." });
      return false;
    }
    if (error instanceof ValidationError) {
      await writeAuditSafely({ action: "PIN_CHECK", outcome: "REJECTED", userId: adminId, metadata: { operation } });
      res.status(403).json({ success: false, code: "PIN_REJECTED", message: error.message });
      return false;
    }
    throw error;
  }
}

// Imagem com sessão: nunca em cache partilhada; o tipo vem do que foi confirmado ao guardar.
async function sendPhoto(res: Response, userId: number) {
  const photo = await staffPhotos.get(userId);
  if (!photo) return res.status(404).json({ success: false, message: "Sem foto." });
  res.setHeader("Content-Type", photo.mime);
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  return res.send(photo.data);
}

export const adminController = {
  // ── Entrada e saída da administração ──
  async login(req: Request, res: Response) {
    try {
      const result = await staffLogin("admin", req.body ?? {});
      res.setHeader("Cache-Control", "no-store");
      return res.json({ success: true, ...result });
    } catch (error) { return fail(res, error, "login"); }
  },

  async loginMfa(req: Request, res: Response) {
    try {
      const result = await staffLoginMfa(req.body ?? {});
      res.setHeader("Cache-Control", "no-store");
      return res.json({ success: true, ...result });
    } catch (error) { return fail(res, error, "loginMfa"); }
  },

  async mfaSetup(req: Request, res: Response) {
    try {
      res.setHeader("Cache-Control", "no-store");
      return res.json({ success: true, ...(await adminMfa.setup(req.user!.userId)) });
    } catch (error) { return fail(res, error, "mfaSetup"); }
  },

  async mfaEnable(req: Request, res: Response) {
    try {
      if (!(await confirmPin(req, res, "ADMIN_MFA_ENABLE"))) return;
      res.setHeader("Cache-Control", "no-store");
      return res.json({ success: true, recoveryCodes: await adminMfa.enable(req.user!.userId, (req.body ?? {}).code) });
    } catch (error) { return fail(res, error, "mfaEnable"); }
  },

  async installerLogin(req: Request, res: Response) {
    try {
      const result = await staffLogin("installer", req.body ?? {});
      res.setHeader("Cache-Control", "no-store");
      return res.json({ success: true, ...result });
    } catch (error) { return fail(res, error, "installerLogin"); }
  },

  async logout(req: Request, res: Response) {
    const token = bearerToken(req);
    if (token) await adminSession.close(req.user!.userId, token);
    await writeAuditSafely({ action: req.user!.role === "ADMIN" ? "ADMIN_LOGOUT" : "INSTALLER_LOGOUT", outcome: "OK", userId: req.user!.userId });
    return res.json({ success: true });
  },

  async me(req: Request, res: Response) {
    const u = await prisma.user.findUnique({ where: { id: req.user!.userId }, select: { id: true, name: true, email: true, role: true, mustChangePassword: true, pinHash: true, totpEnabledAt: true } });
    if (!u) return res.status(404).json({ success: false, message: "Conta não encontrada." });
    const { mustChangePassword, pinHash, totpEnabledAt, ...user } = u;
    return res.json({
      success: true,
      user: {
        ...user, setupRequired: mustChangePassword, hasPin: pinHash !== null, hasPhoto: await staffPhotos.has(u.id),
        mfaEnabled: totpEnabledAt !== null, mfaSetupRequired: Boolean(req.user!.mfaSetupRequired),
      },
    });
  },

  // ── F6.2: foto de perfil do instalador ──
  async uploadOwnPhoto(req: Request, res: Response) {
    try {
      await staffPhotos.set(req.user!.userId, req.body);
      return res.json({ success: true });
    } catch (error) { return fail(res, error, "uploadOwnPhoto"); }
  },

  async deleteOwnPhoto(req: Request, res: Response) {
    try {
      await staffPhotos.remove(req.user!.userId);
      return res.json({ success: true });
    } catch (error) { return fail(res, error, "deleteOwnPhoto"); }
  },

  async ownPhoto(req: Request, res: Response) {
    return sendPhoto(res, req.user!.userId);
  },

  async installerPhoto(req: Request, res: Response) {
    const id = idParam(req);
    if (!id) return res.status(400).json({ success: false, message: "Instalador inválido." });
    return sendPhoto(res, id);
  },

  async installerSetup(req: Request, res: Response) {
    try {
      await installerAccounts.completeSetup(req.user!.userId, req.body ?? {});
      return res.json({ success: true });
    } catch (error) { return fail(res, error, "installerSetup"); }
  },

  async listInstallers(req: Request, res: Response) {
    try {
      return res.json({ success: true, ...(await installerAccounts.list(req.query)) });
    } catch (error) { return fail(res, error, "listInstallers"); }
  },

  async suggestInstallerEmail(req: Request, res: Response) {
    try {
      return res.json({ success: true, email: await installerAccounts.suggestEmail(req.query.firstName, req.query.lastName) });
    } catch (error) { return fail(res, error, "suggestInstallerEmail"); }
  },

  async createInstaller(req: Request, res: Response) {
    try {
      if (!(await confirmPin(req, res, "ADMIN_INSTALLER_CREATE"))) return;
      const result = await installerAccounts.create(req.user!.userId, req.body ?? {});
      res.setHeader("Cache-Control", "no-store");
      return res.status(201).json({ success: true, ...result });
    } catch (error) { return fail(res, error, "createInstaller"); }
  },

  async installerDetail(req: Request, res: Response) {
    try {
      const id = idParam(req);
      if (!id) return res.status(400).json({ success: false, message: "Instalador inválido." });
      return res.json({ success: true, installer: await installerAccounts.detail(id) });
    } catch (error) { return fail(res, error, "installerDetail"); }
  },

  async updateInstaller(req: Request, res: Response) {
    try {
      const id = idParam(req);
      if (!id) return res.status(400).json({ success: false, message: "Instalador inválido." });
      if (!(await confirmPin(req, res, "ADMIN_INSTALLER_UPDATE"))) return;
      return res.json({ success: true, installer: await installerAccounts.update(req.user!.userId, id, req.body ?? {}) });
    } catch (error) { return fail(res, error, "updateInstaller"); }
  },

  async resetInstallerCredentials(req: Request, res: Response) {
    try {
      const id = idParam(req);
      if (!id) return res.status(400).json({ success: false, message: "Instalador inválido." });
      if (!(await confirmPin(req, res, "ADMIN_INSTALLER_RESET"))) return;
      const result = await installerAccounts.resetCredentials(req.user!.userId, id);
      res.setHeader("Cache-Control", "no-store");
      return res.json({ success: true, ...result });
    } catch (error) { return fail(res, error, "resetInstallerCredentials"); }
  },

  async overview(_req: Request, res: Response) {
    try {
      return res.json({ success: true, overview: await adminService.overview() });
    } catch (error) { return fail(res, error, "overview"); }
  },

  async fleet(req: Request, res: Response) {
    try {
      return res.json({ success: true, ...(await fleetService.fleet(req.user!.userId)) });
    } catch (error) { return fail(res, error, "fleet"); }
  },

  async recentEvents(req: Request, res: Response) {
    try {
      return res.json({ success: true, ...(await fleetService.recentEvents(req.query.limit)) });
    } catch (error) { return fail(res, error, "recentEvents"); }
  },

  async listDevices(req: Request, res: Response) {
    try {
      return res.json({ success: true, ...(await adminService.listDevices(req.query)) });
    } catch (error) { return fail(res, error, "listDevices"); }
  },

  async insights(req: Request, res: Response) {
    try {
      // Abre as ocorrências em falta primeiro, para "Precisa de atenção" levar à ocorrência de cada veículo.
      await incidentsService.sync().catch((e) => console.error("[SentriX Admin] sync de ocorrências:", e instanceof Error ? e.message : e));
      const [attention, activity] = await Promise.all([insightsService.attention(), insightsService.activity(req.query.limit)]);
      return res.json({ success: true, attention, activity });
    } catch (error) { return fail(res, error, "insights"); }
  },

  // ── Instalações (F6): instalador (só as suas) e administrador (todas) ──
  async listInstallations(req: Request, res: Response) {
    try {
      return res.json({ success: true, ...(await installationsService.list(actorOf(req), req.query)) });
    } catch (error) { return fail(res, error, "listInstallations"); }
  },

  async installationDetail(req: Request, res: Response) {
    try {
      const id = idParam(req);
      if (!id) return res.status(400).json({ success: false, message: "Instalação inválida." });
      return res.json({ success: true, installation: await installationsService.detail(actorOf(req), id) });
    } catch (error) { return fail(res, error, "installationDetail"); }
  },

  async startInstallation(req: Request, res: Response) {
    try {
      return res.status(201).json({ success: true, ...(await installationsService.start(actorOf(req), req.body ?? {})) });
    } catch (error) { return fail(res, error, "startInstallation"); }
  },

  // ── Tarefas atribuídas pela administração (Fase 0) ──
  async assignInstallation(req: Request, res: Response) {
    try {
      return res.status(201).json({ success: true, ...(await installationTasks.assign(actorOf(req), req.body ?? {})) });
    } catch (error) { return fail(res, error, "assignInstallation"); }
  },

  async reassignInstallation(req: Request, res: Response) {
    try {
      const id = idParam(req);
      if (!id) return res.status(400).json({ success: false, message: "Instalação inválida." });
      await installationTasks.reassign(actorOf(req), id, (req.body ?? {}).installerId);
      return res.json({ success: true });
    } catch (error) { return fail(res, error, "reassignInstallation"); }
  },

  // ── Encomendas (Fase C): comprovativo não fiscal + referência da fatura externa ──
  async listOrders(req: Request, res: Response) {
    try {
      return res.json({ success: true, paymentMethods: PAYMENT_METHODS, ...(await ordersService.list(req.query)) });
    } catch (error) { return fail(res, error, "listOrders"); }
  },

  async orderDetail(req: Request, res: Response) {
    try {
      const id = idParam(req);
      if (!id) return res.status(400).json({ success: false, message: "Encomenda inválida." });
      return res.json({ success: true, order: await ordersService.detail(id) });
    } catch (error) { return fail(res, error, "orderDetail"); }
  },

  async createOrder(req: Request, res: Response) {
    try {
      return res.status(201).json({ success: true, ...(await ordersService.create(actorOf(req), req.body ?? {})) });
    } catch (error) { return fail(res, error, "createOrder"); }
  },

  async prices(_req: Request, res: Response) {
    try {
      return res.json({ success: true, prices: await bookingOrders.prices() });
    } catch (error) { return fail(res, error, "prices"); }
  },

  async paymentDetails(_req: Request, res: Response) {
    try {
      return res.json({ success: true, details: await bookingOrders.paymentDetails() });
    } catch (error) { return fail(res, error, "paymentDetails"); }
  },

  async setPaymentDetails(req: Request, res: Response) {
    try {
      if (!(await confirmPin(req, res, "PAYMENT_DETAILS"))) return;
      return res.json({ success: true, details: await bookingOrders.setPaymentDetails(actorOf(req), req.body ?? {}) });
    } catch (error) { return fail(res, error, "setPaymentDetails"); }
  },

  async setPrices(req: Request, res: Response) {
    try {
      return res.json({ success: true, prices: await bookingOrders.setPrices(actorOf(req), req.body ?? {}) });
    } catch (error) { return fail(res, error, "setPrices"); }
  },

  async confirmOrderPayment(req: Request, res: Response) {
    try {
      const id = idParam(req);
      if (!id) return res.status(400).json({ success: false, message: "Encomenda inválida." });
      return res.json({ success: true, ...(await bookingOrders.confirmPayment(actorOf(req), id, (req.body ?? {}).paymentMethod)) });
    } catch (error) { return fail(res, error, "confirmOrderPayment"); }
  },

  async listSubscriptions(_req: Request, res: Response) {
    try {
      return res.json({ success: true, items: await subscriptions.adminList() });
    } catch (error) { return fail(res, error, "listSubscriptions"); }
  },

  async renewSubscription(req: Request, res: Response) {
    try {
      const id = idParam(req);
      if (!id) return res.status(400).json({ success: false, message: "Subscrição inválida." });
      return res.json({ success: true, ...(await subscriptions.renewNow(actorOf(req), id)) });
    } catch (error) { return fail(res, error, "renewSubscription"); }
  },

  async cancelOrder(req: Request, res: Response) {
    try {
      const id = idParam(req);
      if (!id) return res.status(400).json({ success: false, message: "Encomenda inválida." });
      await ordersService.cancel(actorOf(req), id, (req.body ?? {}).reason);
      return res.json({ success: true });
    } catch (error) { return fail(res, error, "cancelOrder"); }
  },

  async deleteOrder(req: Request, res: Response) {
    try {
      const id = idParam(req);
      if (!id) return res.status(400).json({ success: false, message: "Encomenda inválida." });
      await ordersService.remove(actorOf(req), id);
      return res.json({ success: true });
    } catch (error) { return fail(res, error, "deleteOrder"); }
  },

  async orderProof(req: Request, res: Response) {
    try {
      const id = idParam(req);
      if (!id) return res.status(400).json({ success: false, message: "Encomenda inválida." });
      const proof = await bookingOrders.proof(id);
      if (!proof) return res.status(404).json({ success: false, message: "O cliente ainda não enviou o comprovativo." });
      res.setHeader("Content-Type", proof.mime);
      res.setHeader("Content-Disposition", "attachment");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Cache-Control", "private, no-store");
      return res.send(proof.data);
    } catch (error) { return fail(res, error, "orderProof"); }
  },

  async orderInvoice(req: Request, res: Response) {
    try {
      const id = idParam(req);
      if (!id) return res.status(400).json({ success: false, message: "Encomenda inválida." });
      await ordersService.setInvoiceReference(actorOf(req), id, (req.body ?? {}).invoiceReference);
      return res.json({ success: true });
    } catch (error) { return fail(res, error, "orderInvoice"); }
  },

  async orderReceipt(req: Request, res: Response) {
    try {
      const id = idParam(req);
      if (!id) return res.status(400).json({ success: false, message: "Encomenda inválida." });
      const { prisma } = await import("../lib/prisma");
      const doc = await prisma.signedDocument.findFirst({ where: { orderId: id, kind: "ORDER_RECEIPT" }, orderBy: { id: "desc" } });
      if (!doc) return res.status(404).json({ success: false, message: "Comprovativo não encontrado." });
      const { filename, pdf } = await renderDocumentPdf(doc);
      return res.json({ success: true, filename, pdf: pdf.toString("base64") });
    } catch (error) { return fail(res, error, "orderReceipt"); }
  },

  async adminGeocode(req: Request, res: Response) {
    try {
      const { results } = await routeGuardService.geocode(req.query.q, req.query.lat, req.query.lon);
      return res.json({ success: true, results, attribution: ROUTEGUARD_ATTRIBUTION });
    } catch (error) {
      if (error instanceof ValidationError) return res.status(400).json({ success: false, code: "VALIDATION_ERROR", message: error.message });
      if (error instanceof RouteGuardError) return res.status(error.status).json({ success: false, code: error.code, message: error.message });
      return fail(res, error, "adminGeocode");
    }
  },

  async availableDevices(_req: Request, res: Response) {
    try {
      return res.json({ success: true, devices: await installationTasks.availableDevices() });
    } catch (error) { return fail(res, error, "availableDevices"); }
  },

  async suggestInstallers(req: Request, res: Response) {
    try {
      return res.json({ success: true, installers: await installationTasks.suggestInstallers(req.query) });
    } catch (error) { return fail(res, error, "suggestInstallers"); }
  },

  async respondInstallationTask(req: Request, res: Response) {
    try {
      const id = idParam(req);
      if (!id) return res.status(400).json({ success: false, message: "Instalação inválida." });
      await installationTasks.respond(actorOf(req), id, req.body ?? {});
      return res.json({ success: true });
    } catch (error) { return fail(res, error, "respondInstallationTask"); }
  },

  async beginInstallationTask(req: Request, res: Response) {
    try {
      const id = idParam(req);
      if (!id) return res.status(400).json({ success: false, message: "Instalação inválida." });
      return res.json({ success: true, ...(await installationTasks.begin(actorOf(req), id, req.body ?? {})) });
    } catch (error) { return fail(res, error, "beginInstallationTask"); }
  },

  async installationChecklist(req: Request, res: Response) {
    try {
      const id = idParam(req);
      if (!id) return res.status(400).json({ success: false, message: "Instalação inválida." });
      return res.json({ success: true, ...(await installationsService.checklist(actorOf(req), id, (req.body ?? {}).checklist)) });
    } catch (error) { return fail(res, error, "installationChecklist"); }
  },

  async installationTest(req: Request, res: Response) {
    try {
      const id = idParam(req);
      if (!id) return res.status(400).json({ success: false, message: "Instalação inválida." });
      return res.json({ success: true, result: await installationsService.test(actorOf(req), id) });
    } catch (error) { return fail(res, error, "installationTest"); }
  },

  // Concluir fecha o registo oficial. Só existe na área do instalador, que entra com email e palavra-passe (sem PIN).
  async completeInstallation(req: Request, res: Response) {
    try {
      const id = idParam(req);
      if (!id) return res.status(400).json({ success: false, message: "Instalação inválida." });
      return res.json({ success: true, ...(await installationsService.complete(actorOf(req), id, req.body ?? {})) });
    } catch (error) { return fail(res, error, "completeInstallation"); }
  },

  async cancelInstallation(req: Request, res: Response) {
    try {
      const id = idParam(req);
      if (!id) return res.status(400).json({ success: false, message: "Instalação inválida." });
      await installationsService.cancel(actorOf(req), id, (req.body ?? {}).reason);
      return res.json({ success: true });
    } catch (error) { return fail(res, error, "cancelInstallation"); }
  },

  // Só na área do instalador (a administração não reativa).
  async reactivateInstallation(req: Request, res: Response) {
    try {
      const id = idParam(req);
      if (!id) return res.status(400).json({ success: false, message: "Instalação inválida." });
      return res.json({ success: true, ...(await installationsService.reactivate(actorOf(req), id)) });
    } catch (error) { return fail(res, error, "reactivateInstallation"); }
  },

  async installationCertificate(req: Request, res: Response) {
    try {
      const id = idParam(req);
      if (!id) return res.status(400).json({ success: false, message: "Instalação inválida." });
      const { filename, pdf } = await installationsService.certificate(actorOf(req), id);
      res.setHeader("Cache-Control", "no-store");
      return res.json({ success: true, filename, pdf: pdf.toString("base64") });
    } catch (error) { return fail(res, error, "installationCertificate"); }
  },

  async listDiagnostics(req: Request, res: Response) {
    try {
      return res.json({ success: true, ...(await diagnosticsService.list(req.query)) });
    } catch (error) { return fail(res, error, "listDiagnostics"); }
  },

  async deviceDiagnostics(req: Request, res: Response) {
    try {
      const id = idParam(req);
      if (!id) return res.status(400).json({ success: false, message: "Dispositivo inválido." });
      return res.json({ success: true, ...(await diagnosticsService.forDevice(id)) });
    } catch (error) { return fail(res, error, "deviceDiagnostics"); }
  },

  async vehicleDetail(req: Request, res: Response) {
    try {
      const id = idParam(req);
      if (!id) return res.status(400).json({ success: false, message: "Veículo inválido." });
      res.setHeader("Cache-Control", "no-store");
      return res.json({ success: true, ...(await vehicleAdminService.detail(req.user!.userId, id)) });
    } catch (error) { return fail(res, error, "vehicleDetail"); }
  },

  // ── Ocorrências (F4) ──
  async listIncidents(req: Request, res: Response) {
    try {
      return res.json({ success: true, ...(await incidentsService.list(req.query)) });
    } catch (error) { return fail(res, error, "listIncidents"); }
  },

  async incidentDetail(req: Request, res: Response) {
    try {
      const id = idParam(req);
      if (!id) return res.status(400).json({ success: false, message: "Ocorrência inválida." });
      return res.json({ success: true, ...(await incidentsService.detail(id)) });
    } catch (error) { return fail(res, error, "incidentDetail"); }
  },

  async addIncidentNote(req: Request, res: Response) {
    try {
      const id = idParam(req);
      if (!id) return res.status(400).json({ success: false, message: "Ocorrência inválida." });
      const note = await incidentsService.addNote(req.user!.userId, id, req.body ?? {});
      return res.status(201).json({ success: true, note });
    } catch (error) { return fail(res, error, "addIncidentNote"); }
  },

  async assignIncident(req: Request, res: Response) {
    try {
      const id = idParam(req);
      if (!id) return res.status(400).json({ success: false, message: "Ocorrência inválida." });
      await incidentsService.assign(req.user!.userId, id, (req.body ?? {}).assigneeId ?? null);
      return res.json({ success: true });
    } catch (error) { return fail(res, error, "assignIncident"); }
  },

  // Fechar e reabrir mudam o registo oficial: pedem o PIN.
  // Fase B: visitas de assistência (anomalia no dispositivo).
  async listVisits(req: Request, res: Response) {
    try {
      return res.json({ success: true, ...(await serviceVisits.adminList(req.query)) });
    } catch (error) { return fail(res, error, "listVisits"); }
  },

  async confirmVisit(req: Request, res: Response) {
    try {
      const id = idParam(req);
      if (!id) return res.status(400).json({ success: false, message: "Pedido inválido." });
      if (!(await confirmPin(req, res, "ADMIN_VISIT_CONFIRM"))) return;
      await serviceVisits.confirm(req.user!.userId, id, (req.body ?? {}).installerId);
      return res.json({ success: true });
    } catch (error) { return fail(res, error, "confirmVisit"); }
  },

  async declineVisit(req: Request, res: Response) {
    try {
      const id = idParam(req);
      if (!id) return res.status(400).json({ success: false, message: "Pedido inválido." });
      if (!(await confirmPin(req, res, "ADMIN_VISIT_DECLINE"))) return;
      await serviceVisits.decline(req.user!.userId, id, (req.body ?? {}).reason);
      return res.json({ success: true });
    } catch (error) { return fail(res, error, "declineVisit"); }
  },

  async completeVisit(req: Request, res: Response) {
    try {
      const id = idParam(req);
      if (!id) return res.status(400).json({ success: false, message: "Visita inválida." });
      // A administração confirma com o PIN; o técnico (área própria, sem PIN) só fecha as suas.
      if (req.user!.role === "ADMIN" && !(await confirmPin(req, res, "ADMIN_VISIT_DONE"))) return;
      await serviceVisits.complete({ userId: req.user!.userId, role: req.user!.role === "ADMIN" ? "ADMIN" : "INSTALLER" }, id, (req.body ?? {}).resultNotes);
      return res.json({ success: true });
    } catch (error) { return fail(res, error, "completeVisit"); }
  },

  async installerVisits(req: Request, res: Response) {
    try {
      return res.json({ success: true, items: await serviceVisits.forInstaller(req.user!.userId) });
    } catch (error) { return fail(res, error, "installerVisits"); }
  },

  async resolveIncident(req: Request, res: Response) {
    try {
      const id = idParam(req);
      if (!id) return res.status(400).json({ success: false, message: "Ocorrência inválida." });
      if (!(await confirmPin(req, res, "ADMIN_INCIDENT_RESOLVE"))) return;
      await incidentsService.resolve(req.user!.userId, id, (req.body ?? {}).resolution);
      return res.json({ success: true });
    } catch (error) { return fail(res, error, "resolveIncident"); }
  },

  async reopenIncident(req: Request, res: Response) {
    try {
      const id = idParam(req);
      if (!id) return res.status(400).json({ success: false, message: "Ocorrência inválida." });
      if (!(await confirmPin(req, res, "ADMIN_INCIDENT_REOPEN"))) return;
      await incidentsService.reopen(req.user!.userId, id);
      return res.json({ success: true });
    } catch (error) { return fail(res, error, "reopenIncident"); }
  },

  async deviceDetail(req: Request, res: Response) {
    try {
      const id = idParam(req);
      if (!id) return res.status(400).json({ success: false, message: "Dispositivo inválido." });
      return res.json({ success: true, ...(await deviceDetailService.detail(req.user!.userId, id)) });
    } catch (error) { return fail(res, error, "deviceDetail"); }
  },

  async devicePositions(req: Request, res: Response) {
    try {
      const id = idParam(req);
      if (!id) return res.status(400).json({ success: false, message: "Dispositivo inválido." });
      return res.json({ success: true, ...(await deviceDetailService.positions(id, req.query.limit)) });
    } catch (error) { return fail(res, error, "devicePositions"); }
  },

  async deviceEvents(req: Request, res: Response) {
    try {
      const id = idParam(req);
      if (!id) return res.status(400).json({ success: false, message: "Dispositivo inválido." });
      return res.json({ success: true, ...(await deviceDetailService.events(id, req.query.page)) });
    } catch (error) { return fail(res, error, "deviceEvents"); }
  },

  async deviceAudit(req: Request, res: Response) {
    try {
      const id = idParam(req);
      if (!id) return res.status(400).json({ success: false, message: "Dispositivo inválido." });
      return res.json({ success: true, ...(await deviceDetailService.audit(id, req.query.page)) });
    } catch (error) { return fail(res, error, "deviceAudit"); }
  },

  async createDevice(req: Request, res: Response) {
    try {
      if (!(await confirmPin(req, res, "ADMIN_DEVICE_CREATE"))) return;
      const issued = await adminService.createDevice(req.user!.userId, req.body ?? {});
      return res.status(201).json({ success: true, issued });
    } catch (error) { return fail(res, error, "createDevice"); }
  },

  async issueClaimCode(req: Request, res: Response) {
    try {
      const id = idParam(req);
      if (!id) return res.status(400).json({ success: false, message: "Dispositivo inválido." });
      if (!(await confirmPin(req, res, "ADMIN_CLAIM_CODE_ISSUE"))) return;
      const issued = await adminService.issueClaimCode(req.user!.userId, id, req.body ?? {});
      return res.json({ success: true, issued });
    } catch (error) { return fail(res, error, "issueClaimCode"); }
  },

  async revokeClaimCode(req: Request, res: Response) {
    try {
      const id = idParam(req);
      if (!id) return res.status(400).json({ success: false, message: "Dispositivo inválido." });
      if (!(await confirmPin(req, res, "ADMIN_CLAIM_CODE_REVOKE"))) return;
      await adminService.revokeClaimCode(req.user!.userId, id);
      return res.json({ success: true });
    } catch (error) { return fail(res, error, "revokeClaimCode"); }
  },

  async listUsers(req: Request, res: Response) {
    try {
      return res.json({ success: true, ...(await adminService.listUsers(req.query)) });
    } catch (error) { return fail(res, error, "listUsers"); }
  },

  async suspendUser(req: Request, res: Response) {
    try {
      const id = idParam(req);
      if (!id) return res.status(400).json({ success: false, message: "Utilizador inválido." });
      if (!(await confirmPin(req, res, "ADMIN_USER_SUSPEND"))) return;
      await adminService.suspendUser(req.user!.userId, id, (req.body ?? {}).reason);
      return res.json({ success: true });
    } catch (error) { return fail(res, error, "suspendUser"); }
  },

  async reactivateUser(req: Request, res: Response) {
    try {
      const id = idParam(req);
      if (!id) return res.status(400).json({ success: false, message: "Utilizador inválido." });
      if (!(await confirmPin(req, res, "ADMIN_USER_REACTIVATE"))) return;
      await adminService.reactivateUser(req.user!.userId, id);
      return res.json({ success: true });
    } catch (error) { return fail(res, error, "reactivateUser"); }
  },

  async verifyUserEmail(req: Request, res: Response) {
    try {
      const id = idParam(req);
      if (!id) return res.status(400).json({ success: false, message: "Utilizador inválido." });
      if (!(await confirmPin(req, res, "ADMIN_USER_VERIFY_EMAIL"))) return;
      await adminService.verifyUserEmail(req.user!.userId, id);
      return res.json({ success: true });
    } catch (error) { return fail(res, error, "verifyUserEmail"); }
  },

  async setUserRole(req: Request, res: Response) {
    try {
      const id = idParam(req);
      if (!id) return res.status(400).json({ success: false, message: "Utilizador inválido." });
      if (!(await confirmPin(req, res, "ADMIN_USER_ROLE_CHANGE"))) return;
      const result = await adminService.setUserRole(req.user!.userId, id, (req.body ?? {}).role);
      return res.json({ success: true, ...result });
    } catch (error) { return fail(res, error, "setUserRole"); }
  },

  async lookupDevice(req: Request, res: Response) {
    try {
      return res.json({ success: true, device: await adminService.lookupDevice(req.user!.userId, req.query.serial) });
    } catch (error) { return fail(res, error, "lookupDevice"); }
  },

  async deviceLabel(req: Request, res: Response) {
    try {
      const id = idParam(req);
      if (!id) return res.status(400).json({ success: false, message: "Dispositivo inválido." });
      const { serial, pdf } = await adminService.deviceLabel(req.user!.userId, id, (req.body ?? {}).code);
      // JSON com o PDF em base64: o cliente da API só trata JSON e o código nunca passa num endereço.
      res.setHeader("Cache-Control", "no-store");
      return res.json({ success: true, filename: `SentriX-etiqueta-${serial}.pdf`, pdf: pdf.toString("base64") });
    } catch (error) { return fail(res, error, "deviceLabel"); }
  },

  async shipDevice(req: Request, res: Response) {
    try {
      const id = idParam(req);
      if (!id) return res.status(400).json({ success: false, message: "Dispositivo inválido." });
      if (!(await confirmPin(req, res, "ADMIN_DEVICE_SHIP"))) return;
      await adminService.shipDevice(req.user!.userId, id, (req.body ?? {}).reference);
      return res.json({ success: true });
    } catch (error) { return fail(res, error, "shipDevice"); }
  },

  async deleteDevice(req: Request, res: Response) {
    try {
      const id = idParam(req);
      if (!id) return res.status(400).json({ success: false, message: "Dispositivo inválido." });
      if (!(await confirmPin(req, res, "ADMIN_DEVICE_DELETE"))) return;
      return res.json({ success: true, ...(await adminService.deleteDevice(req.user!.userId, id)) });
    } catch (error) { return fail(res, error, "deleteDevice"); }
  },

  async restockDevice(req: Request, res: Response) {
    try {
      const id = idParam(req);
      if (!id) return res.status(400).json({ success: false, message: "Dispositivo inválido." });
      if (!(await confirmPin(req, res, "ADMIN_DEVICE_RESTOCK"))) return;
      await adminService.restockDevice(req.user!.userId, id);
      return res.json({ success: true });
    } catch (error) { return fail(res, error, "restockDevice"); }
  },

  async listAudit(req: Request, res: Response) {
    try {
      return res.json({ success: true, ...(await adminService.listAudit(req.query)) });
    } catch (error) { return fail(res, error, "listAudit"); }
  },
};
