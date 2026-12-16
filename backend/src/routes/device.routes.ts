import { Router } from "express";
import { authMiddleware } from "../middlewares/auth.middleware";
import { validateDeviceClaim } from "../controllers/device.controller";
import { vehicleRateLimit } from "../middlewares/vehicle-rate-limit.middleware";
import { deviceClaimRateLimit } from "../middlewares/device-claim-rate-limit.middleware";

const router = Router();

router.post("/claim/validate", vehicleRateLimit, authMiddleware, deviceClaimRateLimit, validateDeviceClaim);

export default router;
