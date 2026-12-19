import { Router } from "express";
import { AuthController } from "../controllers/auth.controller";
import { authMiddleware } from "../middlewares/auth.middleware";
import { getGoogleClientId } from "../services/google-auth.service";
import {
  loginRateLimit,
  registerRateLimit,
  verifyEmailRateLimit,
  resendVerificationRateLimit,
  googleAuthRateLimit,
  unlockRateLimit,
  pinChangeRateLimit,
  passwordResetRequestRateLimit,
  passwordResetConfirmRateLimit,
} from "../middlewares/auth-rate-limit.middleware";
import { verificationStatusRateLimit } from "../middlewares/verify-status-rate-limit";

const router = Router();
const authController = new AuthController();

router.post("/register", registerRateLimit, (req, res) => authController.register(req, res));
router.post("/login", loginRateLimit, (req, res) => authController.login(req, res));
router.post("/verify-email", verifyEmailRateLimit, (req, res) => authController.verifyEmail(req, res));
router.post("/verification-status", verificationStatusRateLimit, (req, res) => authController.verificationStatus(req, res));
router.post("/resend-verification", resendVerificationRateLimit, (req, res) => authController.resendVerification(req, res));
// Diz ao frontend se o botão "Entrar com Google" deve aparecer. Só devolve o Client ID (público).
router.get("/google/config", (_req, res) => {
  const clientId = getGoogleClientId();
  res.json({ enabled: clientId !== null, clientId });
});
router.post("/google", googleAuthRateLimit, (req, res) => authController.googleAuth(req, res));
// Recuperação de conta (palavra-passe esquecida): pedir código por email e definir nova palavra-passe.
router.post("/password-reset/request", passwordResetRequestRateLimit, (req, res) => authController.requestPasswordReset(req, res));
router.post("/password-reset/confirm", passwordResetConfirmRateLimit, (req, res) => authController.confirmPasswordReset(req, res));
router.post("/unlock", unlockRateLimit, (req, res) => authController.unlock(req, res));
router.post("/set-pin", authMiddleware, (req, res) => authController.setPin(req, res));
// Fora da lista do registo no authMiddleware: exige email verificado e PIN já definido.
router.post("/change-pin", pinChangeRateLimit, authMiddleware, (req, res) => authController.changePin(req, res));
router.post("/complete-profile", authMiddleware, (req, res) => authController.completeProfile(req, res));
router.post("/emergency-email", authMiddleware, (req, res) => authController.setEmergencyEmail(req, res));
router.get("/me", authMiddleware, (req, res) => authController.me(req, res));

export default router;
