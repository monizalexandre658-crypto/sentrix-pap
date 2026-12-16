import { Router } from "express";
import { authMiddleware } from "../middlewares/auth.middleware";
import { vehicleRateLimit } from "../middlewares/vehicle-rate-limit.middleware";
import { deviceHealthController } from "../controllers/device-health.controller";

// /api/device-health — fora de /api/vehicles de propósito: o limite por IP dessas rotas conta várias vezes.
const router = Router();

router.get("/:vehicleId", vehicleRateLimit, authMiddleware, deviceHealthController.status);
router.get("/:vehicleId/visit-options", vehicleRateLimit, authMiddleware, deviceHealthController.visitOptions);
router.post("/:vehicleId/visit", vehicleRateLimit, authMiddleware, deviceHealthController.requestVisit);
router.post("/visits/:id/cancel", vehicleRateLimit, authMiddleware, deviceHealthController.cancelVisit);

export default router;
