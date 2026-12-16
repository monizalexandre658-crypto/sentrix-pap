
import { Router } from "express";
import vehicleLocationController from "../controllers/vehicle-location.controller";
import { authMiddleware } from "../middlewares/auth.middleware";
import { vehicleRateLimit } from "../middlewares/vehicle-rate-limit.middleware";
import { requireSubscription } from "../middlewares/subscription.middleware";

const router = Router();

router.use(vehicleRateLimit);
router.use(authMiddleware);

router.post(
  "/:vehicleId/location",
  (req, res) => vehicleLocationController.createLocation(req, res),
);

router.get(
  "/:vehicleId/location",
  (req, res) => vehicleLocationController.getLatestLocation(req, res),
);

router.get(
  "/:vehicleId/location/history",
  requireSubscription("vehicleId"),
  (req, res) => vehicleLocationController.getLocationHistory(req, res),
);

export default router;