import type { CapacitorConfig } from "@capacitor/cli";

// App Android do SentriX (fase 4 da chave do telemóvel): embrulha a mesma app React (pasta dist).
// O endereço do servidor vem de .env.android (VITE_API_URL), lido por "npm run build:android".
const config: CapacitorConfig = {
  appId: "pt.sentrix.app",
  appName: "SentriX",
  webDir: "dist",
  server: {
    androidScheme: "https",
    // Só para testes na rede de casa (servidor em http://IP:3000). Na versão final o servidor usa HTTPS.
    cleartext: true,
  },
  plugins: {
    // Os pedidos à API saem pelo lado nativo do Android: não dependem do CORS do servidor (CORS_ORIGIN só
    // aceita a origem do site).
    CapacitorHttp: { enabled: true },
    // Margens da barra de estado e do recorte da câmara: o WebView dá-as ao CSS em env(safe-area-inset-*)
    // (o index.html tem viewport-fit=cover). "native" não injeta CSS próprio (evita o erro no arranque).
    SystemBars: { insetsHandling: "native" },
    // Entrar com Google nativo (Credential Manager). Só o Google entra na APK; os outros fornecedores ficam de fora.
    SocialLogin: {
      providers: { google: true, facebook: false, apple: false, twitter: false },
      logLevel: 1,
    },
  },
};

export default config;
