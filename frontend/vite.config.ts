import { fileURLToPath } from 'node:url'
import basicSsl from '@vitejs/plugin-basic-ssl'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  // Com um alvo definido, o navegador só fala com o Vite: é o que permite abrir o site noutro aparelho da rede.
  const proxyTarget = env.VITE_PROXY_TARGET

  return {
    // Só para testes noutro aparelho: o iPhone exige HTTPS para dar acesso à câmara.
    plugins: [react(), ...(env.VITE_DEV_HTTPS === '1' ? [basicSsl()] : [])],
    // VITE_ADMIN=off: a área da equipa fica fora do pacote (pages/Admin e pages/Installer passam a um módulo vazio).
    ...(env.VITE_ADMIN === 'off' && {
      resolve: { alias: [{ find: /^\.\/pages\/(Admin|Installer)$/, replacement: fileURLToPath(new URL('./src/pages/AdminDisabled.tsx', import.meta.url)) }] },
    }),
    // VITE_SITE=app (site público): só a administração fica de fora; a área do instalador continua.
    ...(env.VITE_ADMIN !== 'off' && env.VITE_SITE === 'app' && {
      resolve: { alias: [{ find: /^\.\/pages\/Admin$/, replacement: fileURLToPath(new URL('./src/pages/AdminDisabled.tsx', import.meta.url)) }] },
    }),
    ...(proxyTarget && {
      define: { 'import.meta.env.VITE_API_URL': '""' },
      server: { proxy: { '/api': { target: proxyTarget, changeOrigin: true } } },
    }),
  }
})
