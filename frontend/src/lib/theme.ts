import { useSyncExternalStore } from "react";
import { inkFrames } from "./inkReveal";

// Aparência da app: escuro (o original da SentriX) ou claro. A escolha fica guardada neste aparelho.
// O tema claro liga-se com o atributo data-sx-theme="light" na raiz: as cores usam light-dark(), que segue o
// color-scheme da raiz, e os tokens --sx-* têm os valores claros em styles/theme.css.
export type Theme = "dark" | "light";

const KEY = "sentrix_theme";
const META_COLOR: Record<Theme, string> = { dark: "#090a0c", light: "#f3f4f8" };
const listeners = new Set<() => void>();

export function getTheme(): Theme {
  try {
    return localStorage.getItem(KEY) === "light" ? "light" : "dark";
  } catch {
    return "dark";
  }
}

function apply(theme: Theme) {
  const root = document.documentElement;
  if (theme === "light") root.setAttribute("data-sx-theme", "light");
  else root.removeAttribute("data-sx-theme");
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", META_COLOR[theme]);
}

/** `from`: o botão tocado; o tema novo espalha-se a partir dele, como tinta. */
export function setTheme(theme: Theme, from?: Element | null) {
  if (theme === getTheme()) return;
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    // Sem armazenamento (modo privado): muda só nesta visita.
  }
  const change = () => {
    apply(theme);
    listeners.forEach((listener) => listener());
  };
  // O ecrã inteiro passa de um tema ao outro num só gesto, em vez de mudar aos bocados.
  const reduce = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
  const doc = document as Document & { startViewTransition?: (cb: () => void) => { ready: Promise<void>; finished: Promise<void> } };
  if (reduce || typeof doc.startViewTransition !== "function") {
    change();
    return;
  }
  if (!from) {
    doc.startViewTransition(change);
    return;
  }
  const box = from.getBoundingClientRect();
  const root = document.documentElement;
  root.setAttribute("data-ink", "");
  const transition = doc.startViewTransition(change);
  transition.ready
    .then(() => {
      root.animate(
        { clipPath: inkFrames(box.left + box.width / 2, box.top + box.height / 2, window.innerWidth, window.innerHeight) },
        { duration: 900, easing: "cubic-bezier(0.45, 0.05, 0.35, 1)", pseudoElement: "::view-transition-new(root)" },
      );
    })
    // Um segundo toque a meio cancela a mancha: o tema já mudou, só não há animação.
    .catch(() => undefined);
  void transition.finished.catch(() => undefined).then(() => root.removeAttribute("data-ink"));
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useTheme(): Theme {
  return useSyncExternalStore(subscribe, () => (document.documentElement.getAttribute("data-sx-theme") === "light" ? "light" : "dark"), () => "dark");
}
