import { Router } from "express";
import { authMiddleware } from "../middlewares/auth.middleware";
import { vehicleRateLimit } from "../middlewares/vehicle-rate-limit.middleware";
import { pushController } from "../controllers/occupant.controller";

// Notificações push: o telemóvel (Android) ou o browser (Web Push) regista o seu token ao entrar e remove-o ao sair da conta.
const router = Router();
router.use(vehicleRateLimit);
router.get("/web-key", pushController.webKey);
router.post("/tokens", authMiddleware, pushController.register);
router.post("/tokens/remove", authMiddleware, pushController.remove);

export default router;
