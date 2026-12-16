// Navegação mínima entre a app e /admin, sem router: muda o endereço e avisa a App pelo evento popstate.

// A área da equipa pode ficar de fora de uma compilação (VITE_ADMIN=off, ex.: a APK enquanto não está acabada).
// O valor é fixado na compilação, por isso o código do /admin nem entra nesse pacote.
export const ADMIN_ENABLED = import.meta.env.VITE_ADMIN !== "off";
// VITE_SITE=app: o site público (app.…), sem a administração, que vive no seu próprio endereço (admin.…).
// VITE_SITE=admin: o site da administração. Sem valor (desenvolvimento): tudo junto, como antes.
export const SITE = import.meta.env.VITE_SITE as "app" | "admin" | undefined;
export const ADMIN_PANEL_ENABLED = ADMIN_ENABLED && SITE !== "app";

export function isAdminPath(pathname = window.location.pathname): boolean {
  if (!ADMIN_PANEL_ENABLED) return false;
  return pathname === "/admin" || pathname.startsWith("/admin/");
}

// Área do instalador: à parte da administração e da app de cliente.
export function isInstallerPath(pathname = window.location.pathname): boolean {
  if (!ADMIN_ENABLED) return false;
  return pathname === "/instalador" || pathname.startsWith("/instalador/");
}

export const isStaffPath = (pathname = window.location.pathname) => isAdminPath(pathname) || isInstallerPath(pathname);

export function navigate(path: string) {
  if (window.location.pathname !== path) window.history.pushState({}, "", path);
  window.dispatchEvent(new PopStateEvent("popstate"));
}
