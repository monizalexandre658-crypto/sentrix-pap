
import { Router } from "express";
import { authMiddleware } from "../middlewares/auth.middleware";
import { vehicleController, getVehicleEvents, getVehicleLocation } from "../controllers/vehicle.controller";
import {
  immobilizerController,
} from "../controllers/immobilizer.controller";
import { theftController } from "../controllers/theft.controller";
import { modeController } from "../controllers/mode.controller";
import { phoneKeyController } from "../controllers/phone-key.controller";
import { occupantController } from "../controllers/occupant.controller";
import { reportController } from "../controllers/report.controller";
import { vehicleRateLimit } from "../middlewares/vehicle-rate-limit.middleware";
import { requireSubscription } from "../middlewares/subscription.middleware";
import { deviceClaimRateLimit } from "../middlewares/device-claim-rate-limit.middleware";
import { documentExtractionRateLimit } from "../middlewares/ocr-rate-limit.middleware";
import { acceptDocument, vehicleRegistrationUpload } from "../config/multer";

const router = Router();

router.use(vehicleRateLimit);


router.post(
  "/",
  authMiddleware,
  deviceClaimRateLimit,
  documentExtractionRateLimit,
  acceptDocument(vehicleRegistrationUpload.single("document")),
  vehicleController.create,
);


router.post(
  "/:id/emergency-reports",
  authMiddleware,
  theftController.createReport,
);

router.post(
  "/:id/theft-report/share",
  authMiddleware,
  theftController.shareReport,
);


router.get(
  "/:id/theft-declaration",
  authMiddleware,
  theftController.getStatus,
);


router.post(
  "/:id/theft-declaration",
  authMiddleware,
  theftController.declare,
);


router.post(
  "/:id/theft-declaration/clear",
  authMiddleware,
  theftController.clear,
);


router.get(
  "/",
  authMiddleware,
  vehicleController.getMyVehicles,
);


router.get(
  "/:id/verification",
  authMiddleware,
  vehicleController.getVerification,
);


router.get(
  "/:id/immobilizer",
  authMiddleware,
  immobilizerController.getStatus,
);


router.post(
  "/:id/immobilizer/lock",
  authMiddleware,
  immobilizerController.requestLock,
);


router.post(
  "/:id/immobilizer/unlock",
  authMiddleware,
  immobilizerController.requestUnlock,
);


router.post(
  "/:id/immobilizer/confirm",
  authMiddleware,
  immobilizerController.confirmCommand,
);


// Telemóvel do dono como chave (registar e revogar pedem o PIN).
router.get("/:id/phone-keys", authMiddleware, phoneKeyController.list);
router.post("/:id/phone-keys", authMiddleware, phoneKeyController.register);
router.post("/:id/phone-keys/:keyId/revoke", authMiddleware, phoneKeyController.revoke);
// Fim do alerta de coação (PIN normal) e cadeia de avisos (alertas por confirmar).
router.post("/:id/duress/clear", authMiddleware, phoneKeyController.clearDuress);
router.get("/:id/alerts/pending", authMiddleware, phoneKeyController.pendingAlerts);
router.post("/:id/alerts/:alertId/ack", authMiddleware, phoneKeyController.ackAlert);

// "Ninguém fica para trás": proteção (desligar pede o PIN), alerta aberto, histórico e resposta do dono.
router.get("/:id/occupant-protection", authMiddleware, occupantController.getProtection);
router.put("/:id/occupant-protection", authMiddleware, occupantController.setProtection);
router.get("/:id/occupant-alerts/active", authMiddleware, occupantController.active);
router.get("/:id/occupant-alerts", authMiddleware, occupantController.history);
router.post("/:id/occupant-alerts/:alertId/respond", authMiddleware, occupantController.respond);

// Caixa negra verificável: relatórios de ocorrência (link e QR públicos; o dono pode retirá-los).
router.get("/:id/reports", authMiddleware, reportController.list);
router.post("/:id/reports", authMiddleware, requireSubscription("id"), reportController.create);
router.post("/:id/reports/:reportId/revoke", authMiddleware, reportController.revoke);

// Motor de modos: modo de vigilância do veículo (Oficina pede o PIN).
router.get(
  "/:id/mode",
  authMiddleware,
  modeController.get,
);


router.put(
  "/:id/mode",
  authMiddleware,
  modeController.set,
);


router.get(
  "/:id/location",
  authMiddleware,
  getVehicleLocation,
);


router.get(
  "/:id/events",
  authMiddleware,
  getVehicleEvents,
);


router.get(
  "/:id",
  authMiddleware,
  vehicleController.getById,
);


router.put(
  "/:id",
  authMiddleware,
  vehicleController.update,
);


router.delete(
  "/:id",
  authMiddleware,
  vehicleController.delete,
);

export default router;