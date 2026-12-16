import { useEffect, useState } from "react";

// Tema da administração: claro (por omissão, o design novo) ou escuro. Guardado neste browser.
// Separado do tema da app de cliente: quem administra pode preferir um e usar a app no outro.
export type AdminTheme = "light" | "dark";
const KEY = "sentrix_admin_theme";
const EVENT = "sentrix:admin-theme";

export function getAdminTheme(): AdminTheme {
  try { return localStorage.getItem(KEY) === "dark" ? "dark" : "light"; } catch { return "light"; }
}

export function setAdminTheme(next: AdminTheme) {
  const apply = () => {
    try { localStorage.setItem(KEY, next); } catch { /* sem armazenamento: vale só nesta página */ }
    window.dispatchEvent(new CustomEvent<AdminTheme>(EVENT, { detail: next }));
  };
  // A troca esbate num só gesto (transição de vistas), exceto com "reduzir movimento".
  const doc = document as Document & { startViewTransition?: (cb: () => void) => unknown };
  const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  if (doc.startViewTransition && !reduce) doc.startViewTransition(apply);
  else apply();
}

export function useAdminTheme(): AdminTheme {
  const [theme, setTheme] = useState<AdminTheme>(getAdminTheme);
  useEffect(() => {
    const on = (e: Event) => setTheme((e as CustomEvent<AdminTheme>).detail);
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, []);
  return theme;
}
