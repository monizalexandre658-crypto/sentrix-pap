import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import VerifyReport from './pages/VerifyReport.tsx'
import VerifyDocument from './pages/VerifyDocument.tsx'
import './styles/tech-theme.css'
import './styles/car-marker.css'
import './styles/motion.css'
import './styles/theme.css'
import { registerServiceWorker } from './services/webpush'

// Notificações Web Push (iPhone no ecrã principal e browsers): o service worker só mostra notificações.
registerServiceWorker()

// /verificar/<token>: página pública de verificação de um relatório (aberta pelo QR, sem sessão).
const verify = /^\/verificar\/([A-Za-z0-9_-]{22})\/?$/.exec(window.location.pathname)
// /documento/<token>: verificação pública dos documentos do processo digital (certificado, garantia, comprovativo).
const documentToken = /^\/documento\/([A-Za-z0-9_-]{22})\/?$/.exec(window.location.pathname)

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    {verify ? <VerifyReport token={verify[1]} /> : documentToken ? <VerifyDocument token={documentToken[1]} /> : <App />}
  </StrictMode>,
)
