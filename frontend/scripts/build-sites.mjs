// Compila os dois sites publicados a partir do mesmo código (sem dependências novas):
//   dist        → app.<domínio>                (VITE_SITE=app: sem a administração)
//   dist-admin  → administração, fora da internet: o Caddy só a serve em 127.0.0.1:8443 e entra-se por túnel SSH
//                 (VITE_SITE=admin: só abre a administração; VITE_API_URL vazio: a API está no mesmo endereço)
import { execSync } from "node:child_process";

for (const [site, outDir, extra] of [["app", "dist", {}], ["admin", "dist-admin", { VITE_API_URL: "" }]]) {
  console.log(`\n▶ ${site} → ${outDir}`);
  execSync(`npx vite build --outDir ${outDir} --emptyOutDir`, { stdio: "inherit", env: { ...process.env, VITE_SITE: site, ...extra } });
}
