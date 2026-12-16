// Avisos flutuantes (toast): confirmam uma ação sem abrir nada. Qualquer ecrã chama toast.success("…"); o <Toaster />
// (montado uma vez na App) mostra-os. Os erros de um formulário continuam junto ao formulário: o toast é para o
// que já aconteceu, não para o que o utilizador tem de corrigir.
export type ToastKind = "success" | "error" | "info";
export interface ToastItem { id: number; kind: ToastKind; message: string }

const MAX_VISIBLE = 3;
const DURATION_MS: Record<ToastKind, number> = { success: 4000, info: 5000, error: 7000 };

let items: ToastItem[] = [];
let nextId = 1;
const listeners = new Set<(list: ToastItem[]) => void>();
const timers = new Map<number, ReturnType<typeof setTimeout>>();

function emit() {
  for (const listener of listeners) listener(items);
}

export function dismissToast(id: number) {
  const timer = timers.get(id);
  if (timer) globalThis.clearTimeout(timer);
  timers.delete(id);
  items = items.filter((t) => t.id !== id);
  emit();
}

function show(kind: ToastKind, message: string) {
  const text = message.trim();
  if (!text) return;
  // A mesma mensagem duas vezes seguidas não se repete: renova-se o tempo.
  const same = items.find((t) => t.kind === kind && t.message === text);
  if (same) dismissToast(same.id);
  const id = nextId++;
  const all = [...items, { id, kind, message: text }];
  // Só ficam os mais recentes; os que saem deixam de ter temporizador.
  for (const old of all.slice(0, -MAX_VISIBLE)) {
    globalThis.clearTimeout(timers.get(old.id));
    timers.delete(old.id);
  }
  items = all.slice(-MAX_VISIBLE);
  timers.set(id, globalThis.setTimeout(() => dismissToast(id), DURATION_MS[kind]));
  emit();
}

export const toast = {
  success: (message: string) => show("success", message),
  error: (message: string) => show("error", message),
  info: (message: string) => show("info", message),
};

export function subscribeToasts(listener: (list: ToastItem[]) => void): () => void {
  listeners.add(listener);
  listener(items);
  return () => { listeners.delete(listener); };
}
