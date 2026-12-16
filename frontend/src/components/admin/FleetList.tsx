import { useMemo, useState } from "react";
import { timeAgo, type FleetVehicle } from "../../services/admin";
import { navigate } from "../../lib/navigation";
import Icon from "../common/Icon";
import { CATEGORY, CATEGORY_ORDER, vehicleCategory, type VehicleCategory } from "./fleetLabels";
import Skeleton from "../common/Skeleton";

// Lista da frota ao lado da atividade: todos os veículos com a cor do estado, os mais graves primeiro.
// Tocar num veículo leva o mapa até ele; "Dispositivo" abre o detalhe.
type Row = { v: FleetVehicle; cat: VehicleCategory | "none" };

const RANK: Record<VehicleCategory | "none", number> = { risk: 0, suspect: 1, live: 2, stale: 3, none: 4 };

export default function FleetList({ vehicles, serverTime, onFocus, onSelect }: {
  vehicles: FleetVehicle[] | null;
  serverTime: string | null;
  /** "Ver no mapa". */
  onFocus: (vehicleId: number) => void;
  /** Tocar na linha (secção Frota: abre a ficha). Sem ele, tocar na linha leva ao mapa. */
  onSelect?: (vehicleId: number) => void;
}) {
  const [q, setQ] = useState("");

  const rows = useMemo<Row[]>(() => {
    if (!vehicles) return [];
    const term = q.trim().toLowerCase();
    return vehicles
      .filter((v) => !term || [v.plate, v.owner.name, `${v.brand} ${v.model}`, v.device?.serial ?? ""].some((t) => t.toLowerCase().includes(term)))
      .map((v) => ({ v, cat: v.location ? vehicleCategory(v) : ("none" as const) }))
      .sort((a, b) => RANK[a.cat] - RANK[b.cat] || a.v.plate.localeCompare(b.v.plate));
  }, [vehicles, q]);

  const counts = useMemo(() => {
    const c: Record<VehicleCategory, number> = { risk: 0, suspect: 0, live: 0, stale: 0 };
    for (const r of rows) if (r.cat !== "none") c[r.cat]++;
    return c;
  }, [rows]);

  return (
    <div className="adm-panel adm-feed adm-fleetlist" aria-label="Frota">
      <header className="adm-feed-head">
        <span className="adm-kicker">Frota</span>
        <span className="adm-fleetlist-counts">
          {CATEGORY_ORDER.map((k) => counts[k] > 0 && (
            <span key={k} title={CATEGORY[k].label}><span className={`adm-filter-dot adm-cat-${k}`} aria-hidden="true" />{counts[k]}</span>
          ))}
        </span>
      </header>
      <div className="adm-feed-pad">
        <input className="adm-search adm-fleetlist-search" type="search" placeholder="Filtrar matrícula, dono ou série"
          value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filtrar a frota" />
      </div>
      {vehicles === null && <div className="adm-feed-pad"><Skeleton count={4} label="A carregar a frota…" /></div>}
      {vehicles && rows.length === 0 && <p className="adm-muted adm-feed-pad">{q ? "Nenhum veículo com esse filtro." : "Ainda não há veículos."}</p>}
      {rows.length > 0 && (
        <ol className="adm-feed-list adm-fleetlist-rows">
          {rows.map(({ v, cat }) => (
            <li key={v.id} className={cat === "risk" ? "adm-feed-alert" : undefined}>
              <span className={`adm-fleetlist-bar adm-cat-${cat === "none" ? "stale" : cat}`} aria-hidden="true" />
              <button type="button" className="adm-fleetlist-main"
                onClick={() => (onSelect ? onSelect(v.id) : v.location && onFocus(v.id))}
                disabled={!onSelect && !v.location}
                title={onSelect ? "Abrir a ficha do veículo" : v.location ? "Ver no mapa" : "Sem posição: não aparece no mapa"}>
                <strong><span className="adm-serial">{v.plate}</span> <span className="adm-fleetlist-state">{cat === "none" ? "Sem posição" : CATEGORY[cat].label}</span></strong>
                <span className="adm-sub">{v.brand} {v.model} · {v.owner.name}</span>
                <span className="adm-sub">
                  {v.device ? `Último contacto ${timeAgo(v.device.lastContactAt)}` : "Sem dispositivo"}
                  {v.location && serverTime ? ` · posição ${timeAgo(v.location.measuredAt)}` : ""}
                </span>
              </button>
              <span className="adm-fleetlist-actions">
                {v.location && (
                  <button type="button" className="adm-icon-button" onClick={() => onFocus(v.id)} aria-label={`Ver ${v.plate} no mapa`} title="Ver no mapa">
                    <Icon name="locate" size={16} />
                  </button>
                )}
                {v.device && (
                  <button type="button" className="adm-icon-button" onClick={() => navigate(`/admin/dispositivos/${v.device!.id}`)} aria-label={`Abrir o dispositivo de ${v.plate}`} title="Dispositivo">
                    <Icon name="chip" size={16} />
                  </button>
                )}
              </span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
