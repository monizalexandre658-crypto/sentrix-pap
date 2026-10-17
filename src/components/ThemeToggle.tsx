import "./ThemeToggle.css";

interface ThemeToggleProps {
  theme: "light" | "dark";
  onToggle: () => void;
}

function ThemeToggle({ theme, onToggle }: ThemeToggleProps) {
  const isDark = theme === "dark";

  return (
    <button
      type="button"
      className="theme-toggle"
      onClick={onToggle}
      aria-label={
        isDark
          ? "Ativar modo claro"
          : "Ativar modo escuro"
      }
      title={
        isDark
          ? "Mudar para modo claro"
          : "Mudar para modo escuro"
      }
    >
      <span className="theme-toggle-icon" aria-hidden="true">
        {isDark ? "☀" : "☾"}
      </span>

      <span className="theme-toggle-label">
        {isDark ? "Modo claro" : "Modo escuro"}
      </span>
    </button>
  );
}

export default ThemeToggle;
