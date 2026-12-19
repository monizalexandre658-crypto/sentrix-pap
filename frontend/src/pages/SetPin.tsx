import { useState } from "react";
import PinPad from "../components/common/PinPad";
import { API_URL } from "../services/api";

interface SetPinProps {
  token: string;
  onPinSet: () => void;
}

// Definir o PIN em dois passos, no mesmo teclado que o pede no resto da app: escolher e repetir.
export default function SetPin({ token, onPinSet }: SetPinProps) {
  const [chosen, setChosen] = useState("");
  const [confirming, setConfirming] = useState(false);
  // Os PIN não coincidiram ou o servidor recusou: volta-se ao primeiro passo, com a razão à vista.
  const [problem, setProblem] = useState("");

  function restart(message: string) {
    setProblem(message);
    setConfirming(false);
    return message;
  }

  async function save(pin: string): Promise<string | null> {
    if (pin !== chosen) return restart("Os PIN não coincidem. Escolha outra vez.");
    try {
      const res = await fetch(`${API_URL}/api/auth/set-pin`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ pin }),
      });
      if (res.ok) return null;
      const data = (await res.json().catch(() => ({}))) as { message?: string };
      return restart(data.message || "Não foi possível definir o PIN.");
    } catch {
      return "Erro de ligação. Tente novamente.";
    }
  }

  return (
    <main className="pp-screen">
      {confirming ? (
        <PinPad key="confirm" title="Repita o PIN" hint="Para ter a certeza de que é o que escolheu." onComplete={save} onDone={onPinSet} onCancel={() => { setProblem(""); setConfirming(false); }} />
      ) : (
        <PinPad
          key="choose"
          title="Escolha um PIN"
          hint="6 dígitos, que não sejam todos iguais. Protege o acesso à sua conta."
          quiet
          initialError={problem}
          onComplete={(pin) => {
            if (/^(\d)\1{5}$/.test(pin)) return "Não utilize 6 dígitos iguais.";
            setChosen(pin);
            return null;
          }}
          onDone={() => setConfirming(true)}
        />
      )}
    </main>
  );
}
