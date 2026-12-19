import { setTheme, useTheme, type Theme } from "../../lib/theme";

// Opções da app neste aparelho. Por agora, a aparência: escuro (o original) ou claro.
const CHOICES: { value: Theme; label: string; hint: string }[] = [
  { value: "dark", label: "Escuro", hint: "O original da SentriX. Cansa menos a vista à noite e no carro." },
  { value: "light", label: "Claro", hint: "Fundo branco. Lê-se melhor ao sol e em ecrãs com pouco brilho." },
];

export default function OptionsPanel() {
  const theme = useTheme();
  const current = CHOICES.find((choice) => choice.value === theme) ?? CHOICES[0];

  return (
    <div className="op-panel">
      <section className="op-section" aria-labelledby="op-appearance">
        <h3 id="op-appearance" className="op-title">Aparência</h3>
        <div className="op-seg" role="radiogroup" aria-label="Aparência" style={{ "--seg-index": CHOICES.indexOf(current) } as React.CSSProperties}>
          <span className="op-seg-thumb" aria-hidden="true" />
          {CHOICES.map((choice) => (
            <button
              key={choice.value}
              type="button"
              role="radio"
              aria-checked={theme === choice.value}
              className="op-seg-option"
              onClick={(event) => setTheme(choice.value, event.currentTarget)}
            >
              <span className={`op-swatch op-swatch-${choice.value}`} aria-hidden="true" />
              {choice.label}
            </button>
          ))}
        </div>
        <p className="cc-field-help">{current.hint} A escolha fica guardada neste aparelho.</p>
      </section>
    </div>
  );
}
