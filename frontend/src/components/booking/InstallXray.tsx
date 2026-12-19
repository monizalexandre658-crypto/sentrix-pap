import { useState } from "react";
import XrayCar, { type XrayPart, type XrayVehicle } from "../common/XrayCar";

// "Raio-X" da instalação: o carro em transparência, com setas para o sítio de cada peça.
// O texto só aparece ao tocar numa peça. As posições são indicativas: o técnico escolhe o sítio exato.
const PARTS: (XrayPart & { text: string })[] = [
  { id: "power", label: "Energia", at: [135, 70], text: "Dá energia ao dispositivo e diz se o carro está ligado." },
  { id: "device", label: "Dispositivo", at: [415, 70], text: "Escondido no habitáculo: localização, rede móvel, Bluetooth e movimento." },
  { id: "radar", label: "Sensor de presença", at: [835, 70], text: "Sente quem fica no carro. Sem câmara nem microfone." },
  { id: "relay", label: "Relé do arranque", at: [235, 728], text: "Impede o motor de pegar. Nunca o desliga em andamento." },
];

export default function InstallXray({ vehicle }: { vehicle?: XrayVehicle }) {
  const [selected, setSelected] = useState<string | null>(null);
  const part = PARTS.find((p) => p.id === selected);
  return (
    <section className="bk-xray" aria-label="O que fica no seu carro">
      <XrayCar
        label="Carro em transparência, com o sítio de cada peça"
        vehicle={vehicle}
        parts={PARTS}
        selected={selected}
        onSelect={(id) => setSelected((current) => (current === id ? null : id))}
      />
      <p className="bk-xray-note" aria-live="polite">{part ? part.text : "Posições indicativas. Toque numa peça para saber mais."}</p>
    </section>
  );
}
