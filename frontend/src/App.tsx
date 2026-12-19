import { lazy, Suspense, useEffect, useRef, useState } from "react";
import "./App.css";

import TechBackground from "./components/TechBackground";
import { apiFetch, EXPIRED_TOKEN_KEY } from "./services/api";
import UnlockSession from "./pages/UnlockSession";
import Login from "./pages/Login";
import Register from "./pages/Register";
import VerifyEmail from "./pages/VerifyEmail";
import SetPin from "./pages/SetPin";
import Landing from "./pages/Landing";
import Dashboard from "./pages/Dashboard";
import { isInstallerPath, isStaffPath, navigate } from "./lib/navigation";
import SentrixAssistant from "./components/assistant/SentrixAssistant";
import IntroSplash from "./components/intro/IntroSplash";
import WelcomeTour from "./components/intro/WelcomeTour";
import { introAlreadyShown, markIntroShown, markTourPending, shouldShowTour, markTourSeen } from "./lib/intro";
import Toaster from "./components/common/Toaster";
import { Capacitor } from "@capacitor/core";
import { COMPACT_QUERY } from "./hooks/useMediaQuery";
import ConfirmEmail, { readConfirmLink } from "./pages/ConfirmEmail";

// Carregado só quando se abre /admin; com VITE_ADMIN=off fica fora do pacote.
// (A condição fica escrita aqui, e não via ADMIN_ENABLED, para o compilador a resolver antes de criar o pedaço.)
// No site público (VITE_SITE=app) também fica de fora: a administração tem o seu próprio endereço.
const Admin = import.meta.env.VITE_ADMIN !== "off" && import.meta.env.VITE_SITE !== "app" ? lazy(() => import("./pages/Admin")) : null;
const Installer = import.meta.env.VITE_ADMIN !== "off" ? lazy(() => import("./pages/Installer")) : null;

type AppView =
  | "loading"
  | "landing"
  | "login"
  | "register"
  | "pending_verification"
  | "confirm_email"
  | "pending_pin"
  | "unlock"
  | "dashboard"
  | "admin";

// O /admin é uma área à parte, com entrada própria: não depende da sessão da app de cliente.
function homeView(): AppView {
  return "dashboard";
}

// Telemóvel: a app Android ou um ecrã estreito.
function isPhone(): boolean {
  return Capacitor.isNativePlatform() || window.matchMedia(COMPACT_QUERY).matches;
}

// Sem sessão: no telemóvel não há página inicial — depois da animação de entrada aparece logo o login
// (com "Criar conta"); no computador abre a página inicial, que explica o produto.
function publicStartView(): AppView {
  return isPhone() ? "login" : "landing";
}

function App() {
  const [view, setView] = useState<AppView>("loading");
  // Botão "Confirmar a conta" do email: lido uma vez, ao abrir.
  const [confirmLink] = useState(() => readConfirmLink(window.location.hash));

  // Transient registration / verification state (not persisted)
  const [pendingUserId, setPendingUserId] = useState<number>(0);
  const [pendingEmail, setPendingEmail] = useState<string>("");
  const [pendingToken, setPendingToken] = useState<string>("");
  const [pendingWaitToken, setPendingWaitToken] = useState<string>("");
  // Whether email was just verified (show success hint on login page)
  const [verifiedJustNow, setVerifiedJustNow] = useState(false);
  // Whether the verification email was sent successfully during registration
  const [emailWasSent, setEmailWasSent] = useState(true);
  const [sessionExpired, setSessionExpired] = useState(false);
  // Sessão expirada com o painel aberto: o PIN aparece por cima, sem fechar o que estava aberto.
  const [locked, setLocked] = useState(false);
  // Abertura animada: só antes do login (sem sessão) e uma vez por arranque da app.
  const [showIntro, setShowIntro] = useState(() => !confirmLink && !isStaffPath() && !localStorage.getItem("sentrix_token") && !introAlreadyShown());
  // Guia de boas-vindas: depois de criar a conta (PIN definido) ou na primeira vez na app Android.
  const [showTour, setShowTour] = useState(false);
  const viewRef = useRef(view);
  useEffect(() => {
    viewRef.current = view;
    // No telemóvel a página inicial não existe: qualquer caminho que lá vá dar abre o login.
    if (view === "landing" && isPhone()) setView("login");
  }, [view]);

  useEffect(() => {
    const token = localStorage.getItem("sentrix_token");
    const expired = localStorage.getItem(EXPIRED_TOKEN_KEY);
    // Site da administração: qualquer endereço que não seja da equipa leva à entrada do /admin.
    if (import.meta.env.VITE_SITE === "admin" && !isStaffPath()) window.history.replaceState({}, "", "/admin");
    if (isStaffPath()) { setView("admin"); return; }
    if (confirmLink) {
      // O código sai logo do endereço e do histórico do navegador.
      window.history.replaceState(window.history.state, "", window.location.pathname);
      setView("confirm_email");
      return;
    }
    setView(token ? "dashboard" : expired ? "unlock" : publicStartView());
  }, [confirmLink]);

  // /admin ↔ resto do site: o endereço decide. Sair do /admin volta ao início da app (com ou sem sessão).
  useEffect(() => {
    function onPopState() {
      if (isStaffPath()) { setView("admin"); return; }
      if (viewRef.current === "admin") {
        setView(localStorage.getItem("sentrix_token") ? "dashboard" : publicStartView());
      }
    }
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  useEffect(() => {
    function handleSessionExpired(event: Event) {
      // Sem "expired" é um fim de sessão pedido pelo utilizador.
      const expired = (event as CustomEvent<{ reason?: string }>).detail?.reason === "expired";
      // Uma sessão que expirou continua com o PIN; sem ela, volta ao início.
      // A administração tem sessão própria: o fim da sessão da app não lhe mexe.
      if (viewRef.current === "admin") return;
      if (expired && localStorage.getItem(EXPIRED_TOKEN_KEY)) {
        if (viewRef.current === "dashboard") setLocked(true);
        else setView("unlock");
        return;
      }
      setLocked(false);
      setSessionExpired(expired);
      setView(expired ? "login" : publicStartView());
    }

    // A sessão é válida mas o registo ficou a meio: leva o utilizador ao passo em falta.
    async function handleAccountIncomplete(event: Event) {
      const code = (event as CustomEvent<{ code?: string }>).detail?.code;
      const token = localStorage.getItem("sentrix_token") ?? "";
      setPendingToken(token);
      setPendingWaitToken("");

      if (code === "PIN_NOT_SET") {
        setView("pending_pin");
        return;
      }

      try {
        const { user } = await apiFetch("/api/auth/me");
        setPendingUserId(user.id);
        setPendingEmail(user.email);
        setView("pending_verification");
      } catch {
        setView("login");
      }
    }

    window.addEventListener("sentrix:session-expired", handleSessionExpired);
    window.addEventListener("sentrix:account-incomplete", handleAccountIncomplete);
    return () => {
      window.removeEventListener("sentrix:session-expired", handleSessionExpired);
      window.removeEventListener("sentrix:account-incomplete", handleAccountIncomplete);
    };
  }, []);

  // ── Callbacks ────────────────────────────────────────────────

  function handleRegistered(userId: number, email: string, emailSent: boolean, waitToken: string) {
    setPendingWaitToken(waitToken);
    setPendingToken("");
    setPendingUserId(userId);
    setPendingEmail(email);
    setEmailWasSent(emailSent);
    setView("pending_verification");
  }

  function handleVerificationRequired(userId: number, email: string, token: string) {
    setPendingWaitToken("");
    setPendingUserId(userId);
    setPendingEmail(email);
    setPendingToken(token);
    setView("pending_verification");
  }

  function handlePinRequired(token: string) {
    setPendingToken(token);
    setView("pending_pin");
  }

  function handleEmailVerified() {
    const existingToken = localStorage.getItem("sentrix_token") || pendingToken;
    if (existingToken) {
      // Login flow: token already available → go directly to PIN
      setPendingToken(existingToken);
      setView("pending_pin");
    } else {
      // Register flow: no token yet → need to login first
      setVerifiedJustNow(true);
      setView("login");
    }
  }

  function handlePinSet() {
    // O PIN é o último passo de uma conta nova: o guia aparece ao entrar no painel.
    markTourPending();
    setView(homeView());
  }

  useEffect(() => {
    if (view === "dashboard" && !locked && shouldShowTour()) setShowTour(true);
  }, [view, locked]);

  // ── Render ────────────────────────────────────────────────────

  let page: React.ReactNode;

  switch (view) {
    case "loading":
      page = (
        <main className="app-loading">
          <p>A carregar a SentriX...</p>
        </main>
      );
      break;

    case "landing":
      page = (
        <Landing
          onLogin={() => setView("login")}
          onRegister={() => setView("register")}
        />
      );
      break;

    case "register":
      page = (
        <Register
          onRegistered={handleRegistered}
          onLogin={() => setView("login")}
          onBack={() => setView("login")}
          onPinRequired={handlePinRequired}
          onGoogleSuccess={() => {
            localStorage.removeItem(EXPIRED_TOKEN_KEY);
            setSessionExpired(false);
            setView(homeView());
          }}
        />
      );
      break;

    case "pending_verification":
      page = (
        <VerifyEmail
          userId={pendingUserId}
          email={pendingEmail}
          emailSent={emailWasSent}
          waitToken={pendingWaitToken}
          token={pendingToken}
          onVerified={handleEmailVerified}
        />
      );
      break;

    case "confirm_email":
      page = confirmLink && (
        <ConfirmEmail
          link={confirmLink}
          onContinue={() => setView(localStorage.getItem("sentrix_token") ? "dashboard" : "login")}
        />
      );
      break;

    case "pending_pin":
      page = (
        <SetPin
          token={pendingToken || localStorage.getItem("sentrix_token") || ""}
          onPinSet={handlePinSet}
        />
      );
      break;

    case "unlock":
      page = (
        <UnlockSession
          onUnlocked={() => setView(homeView())}
          onLoginRequired={() => {
            setSessionExpired(true);
            setView("login");
          }}
        />
      );
      break;

    case "login":
      page = (
        <Login
          onVerificationRequired={handleVerificationRequired}
          onPinRequired={handlePinRequired}
          onLoginSuccess={() => {
            localStorage.removeItem(EXPIRED_TOKEN_KEY);
            setSessionExpired(false);
            setView(homeView());
          }}
          onRegister={() => setView("register")}
          onBack={isPhone() ? undefined : () => setView("landing")}
          sessionExpired={sessionExpired}
          verifiedJustNow={verifiedJustNow}
          onVerifiedJustNowSeen={() => setVerifiedJustNow(false)}
        />
      );
      break;

    case "admin":
      // /admin e /instalador: áreas da equipa, cada uma com a sua entrada.
      page = isInstallerPath()
        ? (Installer ? <Suspense fallback={null}><Installer /></Suspense> : <Dashboard />)
        : Admin
          ? <Suspense fallback={null}><Admin onExit={() => navigate("/")} /></Suspense>
          : <Dashboard />;
      break;

    default:
      page = <Dashboard />;
  }

  return (
    <>
      {/* O mesmo fundo animado da SentriX em toda a app, incluindo a administração. */}
      <TechBackground />
      <div className="app-shell" inert={locked ? true : undefined}>{page}</div>
      <Toaster />
      {(view === "landing" || view === "login" || view === "register") && <SentrixAssistant publicMode />}
      {showTour && view === "dashboard" && !locked && (
        <WelcomeTour
          onClose={() => {
            markTourSeen();
            setShowTour(false);
          }}
        />
      )}
      {showIntro && (
        <IntroSplash
          onDone={() => {
            markIntroShown();
            setShowIntro(false);
          }}
        />
      )}
      {locked && (
        <UnlockSession
          overlay
          onUnlocked={() => setLocked(false)}
          onLoginRequired={() => {
            setLocked(false);
            setSessionExpired(true);
            setView("login");
          }}
        />
      )}
    </>
  );
}

export default App;
