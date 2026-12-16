import express, { Router } from "express";
import { installerAuthMiddleware, requireSetupDone } from "../middlewares/admin.middleware";
import { installerLoginRateLimit } from "../middlewares/auth-rate-limit.middleware";
import { vehicleRateLimit } from "../middlewares/vehicle-rate-limit.middleware";
import { adminController } from "../controllers/admin.controller";

// /api/installer — área do instalador, só para contas INSTALLER (separada da administração e da app de cliente).
// Entrada própria (email e palavra-passe), token só desta área. Vê apenas as suas instalações e o estado técnico
// dos dispositivos (nunca dados do dono). Sem PIN: só email e palavra-passe.
const router = Router();

router.post("/auth/login", installerLoginRateLimit, adminController.installerLogin);

router.use(vehicleRateLimit, installerAuthMiddleware);

router.post("/auth/logout", adminController.logout);
router.get("/me", adminController.me);
// F6.2: foto de perfil (imagem em binário, até 400 KB; o formato confirma-se pelos primeiros bytes).
router.get("/profile/photo", adminController.ownPhoto);
router.put("/profile/photo", express.raw({ type: ["image/jpeg", "image/png", "image/webp"], limit: "400kb" }), adminController.uploadOwnPhoto);
router.delete("/profile/photo", adminController.deleteOwnPhoto);
// Primeira entrada: trocar a palavra-passe gerada pela administração. Até lá, nada mais.
router.post("/account/setup", adminController.installerSetup);
router.use(requireSetupDone);

router.get("/devices/lookup", adminController.lookupDevice);
router.get("/devices/:id/diagnostics", adminController.deviceDiagnostics);

router.get("/installations", adminController.listInstallations);
router.post("/installations", adminController.startInstallation);
router.get("/installations/:id", adminController.installationDetail);
router.put("/installations/:id/checklist", adminController.installationChecklist);
router.post("/installations/:id/test", adminController.installationTest);
router.post("/installations/:id/complete", adminController.completeInstallation);
// Tarefas atribuídas pela administração: aceitar/recusar e começar no local (ler o QR da caixa).
router.post("/installations/:id/respond", adminController.respondInstallationTask);
router.post("/installations/:id/begin", adminController.beginInstallationTask);
router.post("/installations/:id/cancel", adminController.cancelInstallation);
router.post("/installations/:id/reactivate", adminController.reactivateInstallation);
router.post("/installations/:id/certificate", adminController.installationCertificate);
// Visitas de assistência atribuídas a este técnico (fase B).
router.get("/service-visits", adminController.installerVisits);
router.post("/service-visits/:id/complete", adminController.completeVisit);

export default router;
