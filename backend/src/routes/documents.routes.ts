import { Router } from "express";
import { authMiddleware } from "../middlewares/auth.middleware";
import { vehicleRateLimit } from "../middlewares/vehicle-rate-limit.middleware";
import { documentsController } from "../controllers/documents.controller";

// Circuito sem papel, lado do cliente (com sessão): confirmar a instalação e os documentos assinados.
const router = Router();

router.get("/vehicles/:id/installations/pending", vehicleRateLimit, authMiddleware, documentsController.pendingInstallation);
router.post("/vehicles/:id/installations/:installationId/accept", vehicleRateLimit, authMiddleware, documentsController.acceptInstallation);
router.get("/vehicles/:id/installations/:installationId/installer-photo", vehicleRateLimit, authMiddleware, documentsController.installerPhoto);
router.get("/documents", vehicleRateLimit, authMiddleware, documentsController.list);
router.post("/documents/:documentId/pdf", vehicleRateLimit, authMiddleware, documentsController.pdf);

export default router;
