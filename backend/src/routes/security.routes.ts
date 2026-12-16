import { Router } from "express";
import { authMiddleware } from "../middlewares/auth.middleware";
import { pinChangeRateLimit } from "../middlewares/auth-rate-limit.middleware";
import { securityController } from "../controllers/phone-key.controller";

// Guardiões e PIN de coação do dono (/api/security).
const router = Router();

router.get("/guardians", authMiddleware, securityController.listGuardians);
router.post("/guardians", authMiddleware, securityController.addGuardian);
router.delete("/guardians/:guardianId", authMiddleware, securityController.removeGuardian);
router.get("/duress-pin", authMiddleware, securityController.duressStatus);
router.post("/duress-pin", pinChangeRateLimit, authMiddleware, securityController.setDuressPin);

export default router;
