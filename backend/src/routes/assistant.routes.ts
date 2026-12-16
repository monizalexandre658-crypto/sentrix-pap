import { NextFunction, Request, RequestHandler, Response, Router } from "express";
import { rateLimit } from "express-rate-limit";
import { RedisStore } from "rate-limit-redis";
import { ValidationError } from "../errors/validation-error";
import { getRedis } from "../lib/redis";
import { authMiddleware } from "../middlewares/auth.middleware";
import { AssistantError, assistantService, parseChatMessages } from "../services/assistant/assistant.service";

const router = Router();

// Partilhado entre instâncias: protege a quota gratuita diária da Cloudflare.
function createLimiter(prefix: string, limit: () => number, key: (req: Request) => string): RequestHandler {
  const limiter = rateLimit({
    windowMs: 10 * 60 * 1000,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    passOnStoreError: false,
    validate: { keyGeneratorIpFallback: false },
    keyGenerator: key,
    store: new RedisStore({
      prefix,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      sendCommand: (...args: string[]) =>
        getRedis().call(...(args as [string, ...string[]])) as any,
    }),
    message: {
      success: false,
      code: "ASSISTANT_RATE_LIMITED",
      message: "Fez muitas perguntas seguidas. Tente novamente dentro de alguns minutos.",
    },
  });

  return (req: Request, res: Response, next: NextFunction) => {
    limiter(req, res, (err?: unknown) => {
      if (err) {
        console.error("[SentriX IA] Redis indisponível:", err instanceof Error ? err.message : String(err));
        res.status(503).json({ success: false, message: "Serviço temporariamente indisponível. Tente novamente mais tarde." });
        return;
      }
      next();
    });
  };
}

// Por conta.
const accountRateLimit = createLimiter(
  "assistant:",
  () => Number(process.env.ASSISTANT_RATE_LIMIT ?? 20),
  (req) => `user:${req.user?.userId ?? req.ip ?? "unknown"}`,
);

// Sem sessão (página inicial, entrar, criar conta): por endereço IP e mais apertado.
const publicRateLimit = createLimiter(
  "assistant-public:",
  () => Number(process.env.ASSISTANT_PUBLIC_RATE_LIMIT ?? 10),
  (req) => `ip:${req.ip ?? "unknown"}`,
);

async function chat(req: Request, res: Response) {
  try {
    const messages = parseChatMessages((req.body ?? {}).messages);
    const answer = await assistantService.answer(messages);
    return res.status(200).json({ success: true, answer });
  } catch (error) {
    if (error instanceof ValidationError) {
      return res.status(400).json({ success: false, message: error.message });
    }
    if (error instanceof AssistantError) {
      return res.status(error.status).json({ success: false, code: error.code, message: error.message });
    }
    console.error("[SentriX IA] Erro inesperado:", error instanceof Error ? error.name : "desconhecido");
    return res.status(500).json({ success: false, message: "O SENTRIX IA não conseguiu responder." });
  }
}

router.post("/chat", authMiddleware, accountRateLimit, chat);
// Não usa nem envia dados de conta: só a pergunta e o conhecimento geral da aplicação.
router.post("/public-chat", publicRateLimit, chat);

export default router;
