import { useEffect, useId, useState } from "react";
import { adminApi, timeAgo, type AvailableDevice } from "../../services/admin";

// Lista dos dispositivos livres em stock (sem veículo, não enviados e sem instalação aberta), o mais antigo
// primeiro. Escolher um preenche a série; "Outro" deixa escrever ou colar (dispositivo já enviado ao cliente, ou o
// QR da caixa). autoPickFirst: escolhe logo o mais antigo, para sair primeiro.
interface Props {
  value: string;
  onPick: (serial: string) => void;
  autoPickFirst?: boolean;
  disabled?: boolean;
}

export default function StockDevicePicker({ value, onPick, autoPickFirst = false, disabled = false }: Props) {
  const id = useId();
  const [devices, setDevices] = useState<AvailableDevice[] | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let alive = true;
    adminApi.availableDevices()
      .then((list) => {
        if (!alive) return;
        setDevices(list);
        if (autoPickFirst && list[0] && !value) onPick(list[0].serial);
      })
      .catch(() => { if (alive) { setDevices([]); setFailed(true); } });
    return () => { alive = false; };
    // Só ao abrir: a lista não muda enquanto o formulário está aberto.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const inList = devices?.some((d) => d.serial === value) ?? false;
  const selected = inList ? value : "";

  return (
    <label className="cc-field" htmlFor={id}>
      <span>Do stock <em>({devices === null ? "a carregar..." : `${devices.length} ${devices.length === 1 ? "livre" : "livres"}`}, o mais antigo primeiro)</em></span>
      <select id={id} value={selected} disabled={disabled || devices === null} onChange={(e) => onPick(e.target.value)}>
        {devices === null && <option value="">A carregar...</option>}
        {devices !== null && (
          <option value="">{devices.length === 0 ? (failed ? "Não foi possível carregar o stock" : "Sem dispositivos livres em stock") : "Outro (escrever ou colar a série)"}</option>
        )}
        {devices?.map((d) => (
          <option key={d.id} value={d.serial}>
            {d.serial} · registado {timeAgo(d.createdAt)}{d.provisioned ? "" : " · sem credencial"}
          </option>
        ))}
      </select>
    </label>
  );
}
