import { useEffect, useState } from "react";
import "./App.css";

import Login from "./pages/Login";
import Dashboard from "./pages/Dashboard";
import VehicleDetails from "./pages/VehicleDetails";
import ThemeToggle from "./components/ThemeToggle";

type Theme = "light" | "dark";

function App() {
  const [theme, setTheme] = useState<Theme>(() => {
    try {
      return localStorage.getItem("sentrix_theme") === "dark"
        ? "dark"
        : "light";
    } catch {
      return "light";
    }
  });

  const [authenticated, setAuthenticated] = useState(false);
  const [checkingSession, setCheckingSession] = useState(true);
  const [selectedVehicleId, setSelectedVehicleId] =
    useState<number | null>(null);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;

    try {
      localStorage.setItem("sentrix_theme", theme);
    } catch {
      // A aplicação continua a funcionar se o armazenamento estiver indisponível.
    }
  }, [theme]);

  useEffect(() => {
    const token = localStorage.getItem("sentrix_token");

    setAuthenticated(Boolean(token));
    setCheckingSession(false);
  }, []);

  useEffect(() => {
    function handleSessionExpired() {
      setAuthenticated(false);
    }

    window.addEventListener(
      "sentrix:session-expired",
      handleSessionExpired,
    );

    return () => {
      window.removeEventListener(
        "sentrix:session-expired",
        handleSessionExpired,
      );
    };
  }, []);

  function toggleTheme() {
    setTheme((current) =>
      current === "dark" ? "light" : "dark",
    );
  }

  let page;

  if (checkingSession) {
    page = (
      <main className="app-loading">
        <p>A carregar a SentriX...</p>
      </main>
    );
  } else if (!authenticated) {
    page = <Login />;
  } else if (selectedVehicleId !== null) {
    page = (
      <VehicleDetails
        vehicleId={selectedVehicleId}
        onBack={() => setSelectedVehicleId(null)}
      />
    );
  } else {
    page = (
      <Dashboard
        onVehicleSelect={(vehicleId) =>
          setSelectedVehicleId(vehicleId)
        }
      />
    );
  }

  return (
    <>
      {page}
      <ThemeToggle theme={theme} onToggle={toggleTheme} />
    </>
  );
}

export default App;
