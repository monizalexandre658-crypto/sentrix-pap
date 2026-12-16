// Quando mostrar a abertura animada e o guia de boas-vindas (sem dados pessoais: só marcas neste aparelho).
import { Capacitor } from "@capacitor/core";

const INTRO_KEY = "sentrix_intro_shown";      // sessionStorage: uma vez por arranque da app
const TOUR_PENDING_KEY = "sentrix_tour_pending";
const TOUR_SEEN_KEY = "sentrix_tour_seen_v1";

function safeGet(storage: Storage, key: string): string | null {
  try { return storage.getItem(key); } catch { return null; }
}
function safeSet(storage: Storage, key: string, value: string) {
  try { storage.setItem(key, value); } catch { /* sem armazenamento: volta a aparecer, sem mal */ }
}
function safeRemove(storage: Storage, key: string) {
  try { storage.removeItem(key); } catch { /* ignora */ }
}

export function introAlreadyShown(): boolean {
  return safeGet(sessionStorage, INTRO_KEY) === "1";
}

export function markIntroShown() {
  safeSet(sessionStorage, INTRO_KEY, "1");
}

/** Conta acabada de criar (PIN definido): o guia aparece ao entrar no painel. */
export function markTourPending() {
  safeSet(localStorage, TOUR_PENDING_KEY, "1");
}

/**
 * Guia de boas-vindas: depois de criar a conta, ou na primeira vez que se entra na app Android
 * (quem descarregou a app com uma conta que já existia). Nunca duas vezes no mesmo aparelho.
 */
export function shouldShowTour(native = Capacitor.isNativePlatform()): boolean {
  if (safeGet(localStorage, TOUR_SEEN_KEY) === "1") return false;
  return safeGet(localStorage, TOUR_PENDING_KEY) === "1" || native;
}

export function markTourSeen() {
  safeSet(localStorage, TOUR_SEEN_KEY, "1");
  safeRemove(localStorage, TOUR_PENDING_KEY);
}

/** Para o botão "Guia rápido": volta a mostrar o guia. */
export function resetTour() {
  safeRemove(localStorage, TOUR_SEEN_KEY);
  markTourPending();
}
