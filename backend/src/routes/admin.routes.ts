import { Router } from "express";
import { adminAuthMiddleware, requireRole, requireMfaDone } from "../middlewares/admin.middleware";
import { adminLoginRateLimit, adminMfaRateLimit } from "../middlewares/auth-rate-limit.middleware";
import { vehicleRateLimit } from "../middlewares/vehicle-rate-limit.middleware";
import { adminController } from "../controllers/admin.controller";
import { bookingsController } from "../controllers/bookings.controller";

// /api/admin — área de administração, só para contas ADMIN (o instalador tem a sua área: /api/installer).
// Entrada própria (email e palavra-passe) que emite um token só desta área; a sessão fecha após 15 min sem uso.
// As ações que alteram dados pedem o PIN.
const router = Router();
const adminOnly = requireRole("ADMIN");

router.post("/auth/login", adminLoginRateLimit, adminController.login);
// Segundo passo da entrada (código da app autenticadora), com limite de tentativas próprio.
router.post("/auth/mfa", adminMfaRateLimit, adminController.loginMfa);

router.use(vehicleRateLimit, adminAuthMiddleware);

router.post("/auth/logout", adminController.logout);
router.get("/me", adminController.me);
// Dois fatores: sem eles ativos, um administrador só pode ativá-los (ou sair).
router.post("/mfa/setup", adminController.mfaSetup);
router.post("/mfa/enable", adminController.mfaEnable);
router.use(requireMfaDone);

router.get("/devices/lookup", adminOnly, adminController.lookupDevice);
router.get("/devices/available", adminOnly, adminController.availableDevices);
router.get("/devices/:id/diagnostics", adminOnly, adminController.deviceDiagnostics);

// Instalações: o administrador acompanha (ver, cancelar, certificado); quem as faz é o instalador.
router.get("/installations", adminOnly, adminController.listInstallations);
// Tarefas: a administração cria e atribui a um instalador (que recebe um email), reatribui e vê sugestões.
router.post("/installations/tasks", adminOnly, adminController.assignInstallation);
// F7: pedidos de marcação feitos pelos clientes na app.
router.get("/bookings", adminOnly, bookingsController.adminList);
router.post("/bookings/:id/confirm", adminOnly, bookingsController.confirm);
router.post("/bookings/:id/decline", adminOnly, bookingsController.decline);
router.get("/installations/installer-suggestions", adminOnly, adminController.suggestInstallers);
router.post("/installations/:id/reassign", adminOnly, adminController.reassignInstallation);
// Morada da tarefa: a mesma pesquisa do RouteGuard (ORS + Nominatim), com a sua cache e quota.
router.get("/geocode", adminOnly, adminController.adminGeocode);
// Encomendas: comprovativo assinado "não serve de fatura"; a fatura é emitida fora e só se regista a referência.
router.get("/orders", adminOnly, adminController.listOrders);
router.post("/orders", adminOnly, adminController.createOrder);
router.get("/orders/:id", adminOnly, adminController.orderDetail);
router.post("/orders/:id/invoice", adminOnly, adminController.orderInvoice);
router.post("/orders/:id/payment", adminOnly, adminController.confirmOrderPayment);
router.post("/orders/:id/cancel", adminOnly, adminController.cancelOrder);
router.delete("/orders/:id", adminOnly, adminController.deleteOrder);
router.get("/orders/:id/payment-proof", adminOnly, adminController.orderProof);
router.get("/subscriptions", adminOnly, adminController.listSubscriptions);
router.post("/subscriptions/:id/renew", adminOnly, adminController.renewSubscription);
router.get("/prices", adminOnly, adminController.prices);
router.put("/prices", adminOnly, adminController.setPrices);
router.get("/payment-details", adminOnly, adminController.paymentDetails);
router.put("/payment-details", adminOnly, adminController.setPaymentDetails);
router.post("/orders/:id/receipt", adminOnly, adminController.orderReceipt);
router.get("/installations/:id", adminOnly, adminController.installationDetail);
router.post("/installations/:id/cancel", adminOnly, adminController.cancelInstallation);
router.post("/installations/:id/certificate", adminOnly, adminController.installationCertificate);

// Só administrador
router.get("/overview", adminOnly, adminController.overview);
router.get("/fleet", adminOnly, adminController.fleet);
router.get("/events/recent", adminOnly, adminController.recentEvents);
router.get("/insights", adminOnly, adminController.insights);
router.get("/diagnostics", adminOnly, adminController.listDiagnostics);
router.get("/vehicles/:id", adminOnly, adminController.vehicleDetail);

// Fase B: visitas de assistência (anomalia no dispositivo).
router.get("/visits", adminOnly, adminController.listVisits);
router.post("/visits/:id/confirm", adminOnly, adminController.confirmVisit);
router.post("/visits/:id/decline", adminOnly, adminController.declineVisit);
router.post("/visits/:id/complete", adminOnly, adminController.completeVisit);

router.get("/incidents", adminOnly, adminController.listIncidents);
router.get("/incidents/:id", adminOnly, adminController.incidentDetail);
router.post("/incidents/:id/notes", adminOnly, adminController.addIncidentNote);
router.post("/incidents/:id/assign", adminOnly, adminController.assignIncident);
router.post("/incidents/:id/resolve", adminOnly, adminController.resolveIncident);
router.post("/incidents/:id/reopen", adminOnly, adminController.reopenIncident);

router.get("/devices", adminOnly, adminController.listDevices);
router.post("/devices", adminOnly, adminController.createDevice);
router.get("/devices/:id", adminOnly, adminController.deviceDetail);
router.delete("/devices/:id", adminOnly, adminController.deleteDevice);
router.get("/devices/:id/positions", adminOnly, adminController.devicePositions);
router.get("/devices/:id/events", adminOnly, adminController.deviceEvents);
router.get("/devices/:id/audit", adminOnly, adminController.deviceAudit);
router.post("/devices/:id/claim-code", adminOnly, adminController.issueClaimCode);
router.delete("/devices/:id/claim-code", adminOnly, adminController.revokeClaimCode);
router.post("/devices/:id/label", adminOnly, adminController.deviceLabel);
router.post("/devices/:id/ship", adminOnly, adminController.shipDevice);
router.post("/devices/:id/restock", adminOnly, adminController.restockDevice);

router.get("/users", adminOnly, adminController.listUsers);
router.post("/users/:id/suspend", adminOnly, adminController.suspendUser);
router.post("/users/:id/reactivate", adminOnly, adminController.reactivateUser);
router.post("/users/:id/verify-email", adminOnly, adminController.verifyUserEmail);
router.post("/users/:id/role", adminOnly, adminController.setUserRole);

// Instaladores: só a administração os cria (email do domínio dos instaladores + palavra-passe gerada).
router.get("/installers", adminOnly, adminController.listInstallers);
router.get("/installers/suggest-email", adminOnly, adminController.suggestInstallerEmail);
router.post("/installers", adminOnly, adminController.createInstaller);
router.get("/installers/:id", adminOnly, adminController.installerDetail);
router.get("/installers/:id/photo", adminOnly, adminController.installerPhoto);
router.put("/installers/:id", adminOnly, adminController.updateInstaller);
router.post("/installers/:id/reset-credentials", adminOnly, adminController.resetInstallerCredentials);

router.get("/audit", adminOnly, adminController.listAudit);

export default router;
