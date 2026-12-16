import { useEffect, useId, useState, type FormEvent } from "react";
import {
  adminApi, type AddressResult, type DeviceLookup, type InstallerSuggestion, type NewTask,
} from "../../services/admin";
import { ApiError } from "../../services/api";
import { navigate } from "../../lib/navigation";
import { serialFromInput } from "./InstallationsTab";
import StockDevicePicker from "./StockDevicePicker";
import { splitAddress } from "../../lib/addressParts";

// Administração → Instalações → Nova tarefa: dispositivo, cliente, morada (pesquisada, com coordenadas), data e
// instalador (os da mesma localidade primeiro). O instalador recebe um email com o essencial e o link do painel.

const MATCH_LABEL: Record<InstallerSuggestion["match"], string> = {
  LOCALITY: "mesma localidade",
  ZONE: "mesma zona postal",
  OTHER: "outra zona",
};

function localDate(offsetDays: number): string {
  const d = new Date(Date.now() + offsetDays * 86_400_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export default function InstallationTaskForm({ base }: { base: string }) {
  const ids = { serial: useId(), search: useId() };
  const [serialInput, setSerialInput] = useState("");
  const [device, setDevice] = useState<DeviceLookup | null>(null);
  const [form, setForm] = useState({
    customerEmail: "", customerName: "", customerPhone: "", plate: "", brand: "", model: "",
    address: "", postalCode: "", locality: "", day: localDate(1), from: "09:00", to: "12:00", taskNotes: "",
  });
  const [coords, setCoords] = useState<{ latitude: number; longitude: number } | null>(null);
  const [addressQuery, setAddressQuery] = useState("");
  const [addressResults, setAddressResults] = useState<AddressResult[] | null>(null);
  const [installers, setInstallers] = useState<InstallerSuggestion[]>([]);
  const [installerId, setInstallerId] = useState<number | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const set = (key: keyof typeof form) => (event: { target: { value: string } }) => setForm((f) => ({ ...f, [key]: event.target.value }));

  // Sugestões sempre que mudam a localidade, o código postal ou o dia.
  useEffect(() => {
    let alive = true;
    const timer = window.setTimeout(async () => {
      try {
        const list = await adminApi.installerSuggestions({ locality: form.locality, postalCode: form.postalCode, date: `${form.day}T12:00:00` });
        if (!alive) return;
        setInstallers(list);
        setInstallerId((current) => (current && list.some((i) => i.id === current) ? current : list[0]?.id ?? null));
      } catch {
        if (alive) setInstallers([]);
      }
    }, 300);
    return () => { alive = false; window.clearTimeout(timer); };
  }, [form.locality, form.postalCode, form.day]);

  async function lookup(event: FormEvent) {
    event.preventDefault();
    await check(serialInput);
  }

  // Escolher do stock preenche a série e verifica logo.
  function pickFromStock(serial: string) {
    setSerialInput(serial);
    if (serial) void check(serial);
    else setDevice(null);
  }

  async function check(raw: string) {
    const serial = serialFromInput(raw);
    if (!serial) { setError("Escreva a série ou cole o conteúdo do QR da caixa."); return; }
    setBusy("lookup");
    setError(null);
    try {
      setDevice(await adminApi.lookupDevice(serial));
    } catch (err) {
      setDevice(null);
      setError(err instanceof ApiError ? err.message : "Não foi possível verificar o dispositivo.");
    } finally {
      setBusy(null);
    }
  }

  async function searchAddress(event?: { preventDefault(): void }) {
    event?.preventDefault();
    if (addressQuery.trim().length < 3) return;
    setBusy("address");
    setError(null);
    try {
      setAddressResults(await adminApi.searchAddress(addressQuery.trim()));
    } catch (err) {
      setAddressResults(null);
      setError(err instanceof ApiError ? err.message : "Não foi possível pesquisar a morada.");
    } finally {
      setBusy(null);
    }
  }

  function pickAddress(result: AddressResult) {
    const parts = splitAddress(result);
    setForm((f) => ({ ...f, address: parts.address || result.name, postalCode: parts.postalCode, locality: parts.locality || f.locality }));
    setCoords({ latitude: result.latitude, longitude: result.longitude });
    setAddressResults(null);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!device || !installerId) return;
    const start = new Date(`${form.day}T${form.from}:00`);
    const end = form.to ? new Date(`${form.day}T${form.to}:00`) : null;
    const body: NewTask = {
      serial: device.serial, plate: form.plate, brand: form.brand, model: form.model,
      customerEmail: form.customerEmail || undefined, customerName: form.customerName || undefined, customerPhone: form.customerPhone || undefined,
      address: form.address, postalCode: form.postalCode || undefined, locality: form.locality,
      latitude: coords?.latitude, longitude: coords?.longitude,
      scheduledStart: start.toISOString(), scheduledEnd: end ? end.toISOString() : undefined,
      installerId, taskNotes: form.taskNotes || undefined,
    };
    setBusy("save");
    setError(null);
    try {
      const created = await adminApi.assignInstallation(body);
      navigate(`${base}/${created.id}`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Não foi possível criar a tarefa.");
      setBusy(null);
    }
  }

  return (
    <div className="adm-tab adm-install">
      <button type="button" className="adm-linkish adm-back" onClick={() => navigate(base)}>← Instalações</button>
      <h2 className="adm-task-title">Nova tarefa de instalação</h2>
      <p className="adm-sub">O instalador recebe um email com a data, a localidade, o carro e a série. A morada exata e os contactos do cliente só aparecem no painel dele.</p>

      <form className="adm-panel adm-lookup" onSubmit={lookup}>
        <label className="adm-field" htmlFor={ids.serial}>
          <span className="adm-kicker">1 · Dispositivo</span>
          <span className="adm-sub">Série (ex.: SX-04064056A6) ou o conteúdo do QR da caixa.</span>
        </label>
        <StockDevicePicker value={serialInput} onPick={pickFromStock} disabled={busy === "lookup"} />
        <div className="adm-lookup-row">
          <input id={ids.serial} className="adm-search adm-mono-input" value={serialInput} onChange={(e) => setSerialInput(e.target.value)}
            placeholder="SX-…" autoComplete="off" autoCapitalize="characters" spellCheck={false} maxLength={300} />
          <button type="submit" className="cc-primary-button" disabled={busy === "lookup"}>{busy === "lookup" ? "A verificar..." : "Verificar"}</button>
        </div>
        {device && (
          <p className="adm-sub">
            <strong className="adm-serial">{device.serial}</strong> ·{" "}
            {device.associated ? "já associado a um veículo pelo cliente." : "ainda sem veículo: o cliente associa-o na app antes do teste final."}
          </p>
        )}
      </form>

      {device && (
        <form className="adm-panel adm-inst-form" onSubmit={submit}>
          <span className="adm-kicker">2 · Cliente e veículo</span>
          <div className="adm-inst-grid">
            <label className="cc-field adm-inst-wide"><span>Email da conta do cliente <em>(se tiver conta: traz o nome e o telefone)</em></span>
              <input type="email" value={form.customerEmail} onChange={set("customerEmail")} maxLength={120} placeholder="cliente@exemplo.pt" /></label>
            <label className="cc-field"><span>Nome <em>(sem conta)</em></span><input value={form.customerName} onChange={set("customerName")} maxLength={80} /></label>
            <label className="cc-field"><span>Telefone</span><input type="tel" value={form.customerPhone} onChange={set("customerPhone")} maxLength={20} placeholder="912 345 678" /></label>
            <label className="cc-field"><span>Matrícula</span><input value={form.plate} onChange={set("plate")} required maxLength={16} placeholder="AA-00-AA" /></label>
            <label className="cc-field"><span>Marca</span><input value={form.brand} onChange={set("brand")} required maxLength={40} /></label>
            <label className="cc-field"><span>Modelo</span><input value={form.model} onChange={set("model")} required maxLength={60} /></label>
          </div>

          <span className="adm-kicker">3 · Morada da instalação</span>
          <div className="adm-lookup-row">
            <input id={ids.search} className="adm-search" value={addressQuery} onChange={(e) => setAddressQuery(e.target.value)}
              placeholder="Pesquisar morada (ex.: Praceta de São Lázaro, Santarém)" aria-label="Pesquisar morada"
              onKeyDown={(e) => { if (e.key === "Enter") void searchAddress(e); }} />
            <button type="button" className="cc-button" onClick={(e) => void searchAddress(e)} disabled={busy === "address"}>
              {busy === "address" ? "A pesquisar..." : "Pesquisar"}
            </button>
          </div>
          {addressResults && addressResults.length === 0 && <p className="adm-sub">Nenhum resultado: escreva a morada nos campos abaixo.</p>}
          {addressResults && addressResults.length > 0 && (
            <ul className="adm-task-results">
              {addressResults.map((r) => (
                <li key={r.id}><button type="button" onClick={() => pickAddress(r)}><strong>{r.name}</strong><span className="adm-sub">{r.address}</span></button></li>
              ))}
            </ul>
          )}
          <div className="adm-inst-grid">
            <label className="cc-field adm-inst-wide"><span>Morada <em>(rua, número, andar)</em></span>
              <input value={form.address} onChange={(e) => { set("address")(e); setCoords(null); }} required maxLength={160} /></label>
            <label className="cc-field"><span>Código postal</span><input value={form.postalCode} onChange={set("postalCode")} maxLength={8} placeholder="0000-000" pattern="\d{4}-\d{3}" /></label>
            <label className="cc-field"><span>Localidade</span><input value={form.locality} onChange={set("locality")} required maxLength={60} /></label>
          </div>
          {coords && <p className="adm-sub">Coordenadas guardadas ({coords.latitude.toFixed(5)}, {coords.longitude.toFixed(5)}).</p>}

          <span className="adm-kicker">4 · Quando e quem</span>
          <div className="adm-inst-grid">
            <label className="cc-field"><span>Dia</span><input type="date" value={form.day} min={localDate(0)} onChange={set("day")} required /></label>
            <label className="cc-field"><span>Das</span><input type="time" value={form.from} onChange={set("from")} required /></label>
            <label className="cc-field"><span>Até <em>(opcional)</em></span><input type="time" value={form.to} onChange={set("to")} /></label>
            <label className="cc-field adm-inst-wide"><span>Instalador <em>(os mais perto primeiro)</em></span>
              <select value={installerId ?? ""} onChange={(e) => setInstallerId(Number(e.target.value) || null)} required>
                {installers.length === 0 && <option value="">Sem instaladores ativos</option>}
                {installers.map((i) => (
                  <option key={i.id} value={i.id}>
                    {i.name}{i.locality ? ` — ${i.locality}` : ""} · {MATCH_LABEL[i.match]} · {i.tasksThatDay} {i.tasksThatDay === 1 ? "tarefa" : "tarefas"} nesse dia
                  </option>
                ))}
              </select>
            </label>
            <label className="cc-field adm-inst-wide"><span>Notas para o instalador <em>(opcional)</em></span>
              <textarea className="adm-textarea" rows={2} value={form.taskNotes} onChange={set("taskNotes")} maxLength={1000} placeholder="Ex.: carro na garagem, tocar no 2.º esquerdo" /></label>
          </div>

          {error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}
          <button type="submit" className="cc-primary-button" disabled={busy === "save" || !installerId}>
            {busy === "save" ? "A criar..." : "Criar tarefa e avisar o instalador"}
          </button>
        </form>
      )}
      {!device && error && <div className="cc-dialog-error" role="alert"><p>{error}</p></div>}
    </div>
  );
}
