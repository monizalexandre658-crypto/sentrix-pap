import { Router } from "express";
import { documentsController } from "../controllers/documents.controller";
import { vehicleRateLimit } from "../middlewares/vehicle-rate-limit.middleware";
import { reportController } from "../controllers/report.controller";

// Rotas públicas (sem sessão): verificação de relatórios de ocorrência.
const router = Router();

router.get("/reports-key", reportController.publicKey);
router.get("/reports/:token", reportController.publicGet);
// Verificação pública dos documentos do processo digital (certificado, garantia, comprovativo).
router.get("/documents/:token", vehicleRateLimit, documentsController.publicVerify);

export default router;
