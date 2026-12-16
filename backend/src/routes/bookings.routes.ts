import express, { Router } from "express";
import { authMiddleware } from "../middlewares/auth.middleware";
import { vehicleRateLimit } from "../middlewares/vehicle-rate-limit.middleware";
import { bookingsController } from "../controllers/bookings.controller";

// F7 — lado do cliente (com sessão): vagas, pedir, acompanhar e cancelar a marcação da instalação.
const router = Router();

router.get("/bookings/slots", vehicleRateLimit, authMiddleware, bookingsController.slots);
router.get("/bookings", vehicleRateLimit, authMiddleware, bookingsController.list);
router.post("/bookings", vehicleRateLimit, authMiddleware, bookingsController.create);
router.post("/bookings/:id/cancel", vehicleRateLimit, authMiddleware, bookingsController.cancel);
router.delete("/bookings/:id", vehicleRateLimit, authMiddleware, bookingsController.remove);
// Comprovativo de pagamento em binário (imagem ou PDF, até 5 MB); o formato confirma-se pelos primeiros bytes.
router.put("/bookings/:id/payment-proof", vehicleRateLimit, authMiddleware,
  express.raw({ type: ["image/jpeg", "image/png", "image/webp", "application/pdf"], limit: "5mb" }), bookingsController.uploadProof);
router.get("/payment-details", vehicleRateLimit, authMiddleware, bookingsController.paymentDetails);
router.get("/subscriptions/:id", vehicleRateLimit, authMiddleware, bookingsController.subscription);
router.put("/subscriptions/:id/payment-proof", vehicleRateLimit, authMiddleware,
  express.raw({ type: ["image/jpeg", "image/png", "image/webp", "application/pdf"], limit: "5mb" }), bookingsController.subscriptionProof);
router.get("/bookings/:id/technician-photo", vehicleRateLimit, authMiddleware, bookingsController.technicianPhoto);

export default router;
