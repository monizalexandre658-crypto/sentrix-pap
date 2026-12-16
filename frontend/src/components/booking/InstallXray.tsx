// "Raio-X" da instalação: o carro visto de cima, em transparência, com o sítio de cada peça.
// Explica ao cliente o que o técnico vai instalar e porquê, antes de marcar.
// As posições são indicativas: em cada carro o técnico escolhe o sítio exato.
const PARTS = [
  { n: 1, x: 60, y: 52, title: "Relé do arranque", text: "No circuito do motor de arranque. Só serve o imobilizador: impede o motor de pegar, nunca o desliga em andamento." },
  { n: 2, x: 36, y: 66, title: "Alimentação e ignição", text: "Ligação aos 12 V do carro e ao sinal da ignição: é por aqui que o dispositivo sabe se o carro está ligado." },
  { n: 3, x: 60, y: 104, title: "Dispositivo SentriX", text: "Escondido no habitáculo. Tem o GNSS, a rede móvel, o Bluetooth da chave e o sensor de movimento." },
  { n: 4, x: 60, y: 150, title: "Radar de presença", text: "No interior, virado para os bancos: deteta quem fica no carro (Ninguém fica para trás). Não tem câmara nem microfone." },
];

export default function InstallXray() {
  return (
    <details className="bk-xray" open>
      <summary>O que fica no seu carro</summary>
      <div className="bk-xray-body">
        <svg className="bk-xray-car" viewBox="0 0 120 240" role="img" aria-label="Carro visto de cima, com a posição de cada peça">
          {/* Carroçaria, vidros e rodas em traço fino, como numa radiografia. */}
          <path className="bk-xray-shell" d="M38 14h44q16 0 18 18l4 46v118q0 26-24 30H40q-24-4-24-30V78l4-46q2-18 18-18z" />
          <path className="bk-xray-glass" d="M30 82q30-12 60 0l-6 26H36zM34 186h52l4 20q-30 10-60 0z" />
          <path className="bk-xray-line" d="M20 120h80M24 160h72" />
          {[[12, 58], [96, 58], [12, 176], [96, 176]].map(([x, y]) => (
            <rect key={`${x}-${y}`} className="bk-xray-wheel" x={x} y={y} width="12" height="32" rx="4" />
          ))}
          {PARTS.map((part) => (
            <g key={part.n} className="bk-xray-part" style={{ animationDelay: `${part.n * 90}ms` }}>
              <circle cx={part.x} cy={part.y} r="9" />
              <text x={part.x} y={part.y + 3.5} textAnchor="middle">{part.n}</text>
            </g>
          ))}
          <text className="bk-xray-front" x="60" y="9" textAnchor="middle">FRENTE</text>
        </svg>
        <ol className="bk-xray-list">
          {PARTS.map((part) => (
            <li key={part.n}>
              <span className="bk-xray-num" aria-hidden="true">{part.n}</span>
              <span><strong>{part.title}</strong> {part.text}</span>
            </li>
          ))}
        </ol>
      </div>
      <p className="cc-field-help">Posições indicativas: em cada carro o técnico escolhe o sítio exato, escondido e protegido.</p>
    </details>
  );
}
