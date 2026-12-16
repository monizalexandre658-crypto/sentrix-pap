import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import Icon from "../common/Icon";
import { useAdminTheme } from "../../lib/adminTheme";
import type { FleetVehicle, Tone } from "../../services/admin";
import type { FleetDimension } from "./FleetMapLibre";
import { CATEGORY, CATEGORY_ORDER, vehicleCategory, type VehicleCategory } from "./fleetLabels";

const FleetMapLibre = lazy(() => import("./FleetMapLibre"));
const FleetMapLeaflet = lazy(() => import("./FleetMap"));

// O mapa único da administração: toda a frota em tempo real, com a cor de cada estado.
// A legenda também filtra (tocar num estado mostra/esconde esses veículos).
// Se o MapLibre falhar (sem WebGL ou sem o estilo), usa o mapa alternativo (Leaflet), sem 3D.
export default function FleetMapPanel({ vehicles, serverTime, onOpenDevice, focusId = null, focusNonce = 0, fitKey, headline }: {
  vehicles: FleetVehicle[];
  serverTime: string;
  onOpenDevice?: (deviceId: number) => void;
  focusId?: number | null;
  /** Muda a cada pedido: volta a focar mesmo que seja o mesmo veículo. */
  focusNonce?: number;
  /** Quando muda (ex.: o filtro dos indicadores), o mapa reenquadra os veículos mostrados. */
  fitKey?: string;
  headline?: { tone: Tone; text: string };
}) {
  const [dimension, setDimension] = useState<FleetDimension>("2d");
  const theme = useAdminTheme();
  const [expanded, setExpanded] = useState(false);
  const [fitSignal, setFitSignal] = useState(0);
  const [fallback, setFallback] = useState(false);
  const [visible, setVisible] = useState<Set<VehicleCategory>>(() => new Set(CATEGORY_ORDER));
  const [focus, setFocus] = useState<{ id: number; n: number } | null>(() => (focusId ? { id: focusId, n: 1 } : null));
  const [query, setQuery] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);

  useEffect(() => {
    if (focusId) setFocus((f) => ({ id: focusId, n: (f?.n ?? 0) + 1 }));
  }, [focusId, focusNonce]);

  useEffect(() => {
    if (fitKey === undefined) return;
    // Espera que os marcadores do novo filtro estejam no mapa.
    const t = window.setTimeout(() => setFitSignal((n) => n + 1), 60);
    return () => window.clearTimeout(t);
  }, [fitKey]);

  // Pesquisa por matrícula, série do dispositivo, dono ou modelo (só veículos com posição: é para os encontrar no mapa).
  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (q.length < 2) return [];
    return vehicles
      .filter((v) => v.location)
      .filter((v) => [v.plate, v.device?.serial ?? "", v.owner.name, `${v.brand} ${v.model}`].some((t) => t.toLowerCase().includes(q)))
      .slice(0, 6);
  }, [query, vehicles]);

  function pick(v: FleetVehicle) {
    setFocus((f) => ({ id: v.id, n: (f?.n ?? 0) + 1 }));
    setQuery(v.plate);
    setSearchOpen(false);
  }

  useEffect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") setExpanded(false); };
    window.addEventListener("keydown", onKey);
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = overflow;
    };
  }, [expanded]);

  const counts = useMemo(() => {
    const c: Record<VehicleCategory, number> = { risk: 0, suspect: 0, live: 0, stale: 0 };
    for (const v of vehicles) if (v.location) c[vehicleCategory(v)]++;
    return c;
  }, [vehicles]);
  const located = CATEGORY_ORDER.reduce((s, k) => s + counts[k], 0);
  const open = onOpenDevice ? (v: FleetVehicle) => { if (v.device) onOpenDevice(v.device.id); } : undefined;

  function toggle(k: VehicleCategory) {
    setVisible((prev) => {
      const next = new Set(prev);
      if (next.has(k)) next.delete(k);
      else next.add(k);
      // Nunca fica tudo escondido: desligar o último volta a mostrar todos.
      return next.size === 0 ? new Set(CATEGORY_ORDER) : next;
    });
  }

  return (
    <div className={`adm-map adm-fleet${expanded ? " adm-map-expanded" : ""}`} role={expanded ? "dialog" : undefined} aria-label={expanded ? "Mapa da frota ampliado" : undefined}>
      <Suspense fallback={<div className="adm-map-loading-overlay">A carregar o mapa SentriX...</div>}>
        {fallback
          ? <FleetMapLeaflet vehicles={vehicles} serverTime={serverTime} />
          : <FleetMapLibre key={theme} theme={theme} vehicles={vehicles} serverTime={serverTime} dimension={dimension} fitSignal={fitSignal}
              visible={visible} focus={focus} onFailure={() => setFallback(true)} onOpenDevice={open} />}
      </Suspense>

      <div className="adm-map-top">
        <div className={`adm-map-title${headline ? ` adm-map-title-${headline.tone}` : ""}`}>
          <span className="adm-kicker">Mapa SentriX</span>
          {headline && (
            <strong className="adm-map-headline">
              <span className="adm-dot" aria-hidden="true" />{headline.text}
            </strong>
          )}
          <span className="adm-map-counts"><strong>{located}</strong> veículos no mapa</span>
        </div>
        <div className="adm-map-search" role="search">
          <Icon name="search" size={16} />
          <input
            type="search"
            value={query}
            placeholder="Procurar matrícula, série ou dono"
            aria-label="Procurar veículo no mapa"
            aria-expanded={searchOpen && results.length > 0}
            aria-controls="adm-map-results"
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => { setQuery(e.target.value); setSearchOpen(true); setActiveIdx(0); }}
            onFocus={() => setSearchOpen(true)}
            onBlur={() => window.setTimeout(() => setSearchOpen(false), 150)}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") { e.preventDefault(); setActiveIdx((i) => Math.min(i + 1, results.length - 1)); }
              else if (e.key === "ArrowUp") { e.preventDefault(); setActiveIdx((i) => Math.max(i - 1, 0)); }
              else if (e.key === "Enter" && results[activeIdx]) { e.preventDefault(); pick(results[activeIdx]); }
              else if (e.key === "Escape") { e.stopPropagation(); setSearchOpen(false); }
            }}
          />
          {searchOpen && query.trim().length >= 2 && (
            <ul className="adm-map-results" id="adm-map-results" role="listbox">
              {results.length === 0 && <li className="adm-map-noresult">Nenhum veículo no mapa com esse nome.</li>}
              {results.map((v, i) => {
                const cat = vehicleCategory(v);
                return (
                  <li key={v.id} role="option" aria-selected={i === activeIdx}>
                    <button type="button" onMouseDown={(e) => e.preventDefault()} onClick={() => pick(v)} className={i === activeIdx ? "adm-result-active" : undefined}>
                      <span className={`adm-filter-dot adm-cat-${cat}`} aria-hidden="true" />
                      <strong>{v.plate}</strong>
                      <span>{v.brand} {v.model} · {v.owner.name}</span>
                      <em>{CATEGORY[cat].label}</em>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        <div className="adm-map-tools">
          {!fallback && (
            <div className="cc-segmented" role="group" aria-label="Vista do mapa">
              <button type="button" aria-pressed={dimension === "2d"} onClick={() => setDimension("2d")}>2D</button>
              <button type="button" aria-pressed={dimension === "3d"} onClick={() => setDimension("3d")}>3D</button>
            </div>
          )}
          {!fallback && (
            <button type="button" className="tx-map-tool" onClick={() => setFitSignal((n) => n + 1)} aria-label="Ver toda a frota" title="Ver toda a frota">
              <Icon name="locate" size={18} />
            </button>
          )}
          <button type="button" className="tx-map-tool" onClick={() => setExpanded((v) => !v)} aria-pressed={expanded}
            aria-label={expanded ? "Reduzir mapa" : "Ampliar mapa"} title={expanded ? "Reduzir mapa (Esc)" : "Ampliar mapa"}>
            <Icon name={expanded ? "collapse" : "expand"} size={18} />
          </button>
        </div>
      </div>

      {fallback && <p className="adm-map-fallback">Mapa principal indisponível: a usar o alternativo, sem 3D.</p>}
      {!fallback && (
        <div className="adm-map-filters" role="group" aria-label="Estados no mapa (tocar para mostrar ou esconder)">
          {CATEGORY_ORDER.map((k) => (
            <button key={k} type="button" className={`adm-filter adm-filter-${k}`} aria-pressed={visible.has(k)} onClick={() => toggle(k)}
              title={visible.has(k) ? `Esconder: ${CATEGORY[k].label}` : `Mostrar: ${CATEGORY[k].label}`}>
              <span className="adm-filter-dot" aria-hidden="true" />
              <span className="adm-filter-label">{CATEGORY[k].label}</span>
              <strong>{counts[k]}</strong>
            </button>
          ))}
        </div>
      )}
      {located === 0 && !fallback && <div className="adm-map-empty">Nenhum veículo enviou posição ainda.</div>}
    </div>
  );
}
