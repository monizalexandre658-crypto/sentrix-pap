
import { Router } from "express";
import { AuthController } from "../controllers/auth.controller";
import { authMiddleware } from "../middlewares/auth.middleware";
import {
  loginRateLimit,
  registerRateLimit,
} from "../middlewares/auth-rate-limit.middleware";

const router = Router();

const authController = new AuthController();

router.post(
  "/register",
  registerRateLimit,
  (req, res) => authController.register(req, res),
);

router.post(
  "/login",
  loginRateLimit,
  (req, res) => authController.login(req, res),
);

router.get("/me", authMiddleware, (req, res) =>
  authController.me(req, res),
);

export default router;
