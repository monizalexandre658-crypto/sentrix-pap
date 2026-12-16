// RouteGuard — pesquisa de moradas e cálculo de percursos. A app nunca fala diretamente com o fornecedor:
// a chave (ORS_API_KEY) só existe no backend.
//
// Ordem: autenticação (sem sessão não se gasta nada) → limite por conta (Redis, falha fechada) → validação →
// cache → quota global → fornecedor.
import { Router, type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import { ValidationError } from "../errors/validation-error";
import { redisNamespace } from "../lib/redis-namespace";
import { authMiddleware } from "../middlewares/auth.middleware";
import { failClosed, redisStore } from "../middlewares/redis-rate-limit";
import { ROUTEGUARD_ATTRIBUTION, RouteGuardError } from "../services/routeguard/route-provider.service";
import { routeGuardService } from "../services/routeguard/routeguard.service";
import { savedPlacesService } from "../services/routeguard/saved-places.service";

const router = Router();
const namespace = redisNamespace();

function envLimit(name: string, fallback: number): number {
  const value = Number(process.env[name]);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

// Por conta, numa janela de 10 minutos. A pesquisa só acontece quando a pessoa a pede (não letra a letra).
function perAccount(name: string, envName: string, fallback: number) {
  return failClosed(
    rateLimit({
      windowMs: 10 * 60 * 1000,
      limit: () => envLimit(envName, fallback),
      standardHeaders: true,
      legacyHeaders: false,
      passOnStoreError: false,
      validate: { keyGeneratorIpFallback: false },
      keyGenerator: (req) => `user:${req.user?.userId ?? "unknown"}`,
      store: redisStore(`${namespace}:${name}:`),
      message: {
        success: false,
        code: "ROUTEGUARD_RATE_LIMITED",
        message: "Fez muitos pedidos seguidos. Tente novamente dentro de alguns minutos.",
      },
    }),
    name,
  );
}

const geocodeLimit = perAccount("routeguard_geocode", "ROUTEGUARD_GEOCODE_RATE_LIMIT", 30);
const routesLimit = perAccount("routeguard_routes", "ROUTEGUARD_ROUTES_RATE_LIMIT", 20);

function sendError(res: Response, error: unknown) {
  if (error instanceof ValidationError) {
    return res.status(400).json({ success: false, code: "VALIDATION_ERROR", message: error.message });
  }
  if (error instanceof RouteGuardError) {
    return res.status(error.status).json({ success: false, code: error.code, message: error.message });
  }
  console.error("[SentriX RouteGuard] erro inesperado:", error instanceof Error ? error.name : "desconhecido");
  return res.status(500).json({ success: false, message: "Ocorreu um erro inesperado. Tente novamente mais tarde." });
}

router.get("/geocode", authMiddleware, geocodeLimit, async (req: Request, res: Response) => {
  try {
    const { results, cached } = await routeGuardService.geocode(req.query.q, req.query.lat, req.query.lon);
    res.setHeader("Cache-Control", "no-store");
    return res.json({ success: true, results, cached, attribution: ROUTEGUARD_ATTRIBUTION });
  } catch (error) {
    return sendError(res, error);
  }
});

router.post("/routes", authMiddleware, routesLimit, async (req: Request, res: Response) => {
  try {
    const result = await routeGuardService.routes(req.body);
    res.setHeader("Cache-Control", "no-store");
    return res.json({ success: true, ...result, attribution: ROUTEGUARD_ATTRIBUTION });
  } catch (error) {
    return sendError(res, error);
  }
});

// Locais guardados (Casa, Trabalho e outros), na conta: aparecem em todos os dispositivos do cliente.
const placesLimit = perAccount("routeguard_places", "ROUTEGUARD_PLACES_RATE_LIMIT", 60);

router.get("/places", authMiddleware, placesLimit, async (req: Request, res: Response) => {
  try {
    return res.json({ success: true, places: await savedPlacesService.list(req.user!.userId) });
  } catch (error) {
    return sendError(res, error);
  }
});

router.put("/places", authMiddleware, placesLimit, async (req: Request, res: Response) => {
  try {
    return res.json({ success: true, places: await savedPlacesService.replace(req.user!.userId, (req.body ?? {}).places) });
  } catch (error) {
    return sendError(res, error);
  }
});

export default router;
