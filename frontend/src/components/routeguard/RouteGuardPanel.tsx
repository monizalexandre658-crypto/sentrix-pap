import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import type { RouteGuardState } from "../../hooks/useRouteGuard";
import {
  compareToFastest,
  describeTolls,
  fastestRouteId,
  formatRouteDistance,
  formatRouteDuration,
  type PlaceResult,
  type RoutePoint,
} from "../../lib/routeGuard";
import {
  canAddCustom,
  findKind,
  loadSavedPlaces,
  removePlace,
  storeSavedPlaces,
  upsertPlace,
  type SavedPlace,
  type SavedPlaceKind,
} from "../../lib/savedPlaces";
import { fetchSavedPlaces, saveSavedPlaces, searchPlaces } from "../../services/routeguard";
import Icon, { type IconName } from "../common/Icon";
import SwipeRow from "../common/SwipeRow";

function toPoint(place: PlaceResult): RoutePoint {
  return {
    label: place.name,
    detail: place.address !== place.name ? place.address : null,
    latitude: place.latitude,
    longitude: place.longitude,
  };
}

// Pesquisa só quando a pessoa a pede (Enter ou a lupa): os serviços de moradas não permitem pesquisar letra a letra.
function PlaceSearch({
  label,
  placeholder = "Ex.: Rua de Santa Catarina, Porto",
  hideLabel,
  onPick,
  near,
  disabled,
  autoFocus,
}: {
  label: string;
  placeholder?: string;
  hideLabel?: boolean;
  onPick: (point: RoutePoint) => void;
  /** Referência para pôr primeiro os resultados mais perto (pesquisa em todo o país). */
  near: RoutePoint | null;
  disabled?: boolean;
  autoFocus?: boolean;
}) {
  const inputId = useId();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<PlaceResult[] | null>(null);
  const [searched, setSearched] = useState("");
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState("");

  async function submit(event: FormEvent) {
    event.preventDefault();
    const text = query.trim();
    if (text.length < 3) {
      setError("Escreva pelo menos 3 caracteres.");
      return;
    }
    setSearching(true);
    setError("");
    try {
      const response = await searchPlaces(text, near);
      setResults(response.results);
      setSearched(text);
    } catch (err) {
      setResults(null);
      setError(err instanceof Error ? err.message : "Não foi possível pesquisar a morada.");
    } finally {
      setSearching(false);
    }
  }

  // Pediu um número de porta que o mapa não tem: o destino fica na rua (dito, não escondido).
  const askedNumber = /\b\d{1,4}[a-z]?\b/i.test(searched.split(",")[0]);

  return (
    <form className="rg-point" onSubmit={submit} role="search">
      <label className={hideLabel ? "rg-visually-hidden" : "rg-point-label"} htmlFor={inputId}>{label}</label>
      <div className="rg-search">
        <Icon name="search" size={18} />
        <input
          id={inputId}
          type="search"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder={placeholder}
          maxLength={200}
          autoComplete="off"
          enterKeyHint="search"
          disabled={disabled || searching}
          autoFocus={autoFocus}
        />
        <button type="submit" className="rg-search-go" disabled={disabled || searching} aria-label="Pesquisar">
          {searching ? "..." : "Ir"}
        </button>
      </div>
      {error && <p className="rg-error" role="alert">{error}</p>}
      {results && results.length === 0 && (
        <p className="cc-muted" role="status">Nenhum resultado. Experimente acrescentar a localidade (ex.: "…, Santarém").</p>
      )}
      {results && results.length > 0 && (
        <ul className="rg-results" aria-label={`Resultados para ${label.toLowerCase()}`}>
          {results.map((place) => (
            <li key={place.id}>
              <button type="button" onClick={() => onPick(toPoint(place))}>
                <strong>{place.name}</strong>
                {place.address !== place.name && <span>{place.address}</span>}
                {askedNumber && place.kind === "street" && <span className="rg-result-note">O número de porta não consta do mapa: o destino fica na rua.</span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </form>
  );
}

function ChosenPoint({ label, point, onChange, disabled }: { label: string; point: RoutePoint; onChange: () => void; disabled?: boolean }) {
  return (
    <div className="rg-point">
      <span className="rg-point-label">{label}</span>
      <div className="rg-point-chosen">
        <div>
          <strong>{point.label}</strong>
          {point.detail && <span>{point.detail}</span>}
        </div>
        <button type="button" className="cc-button" onClick={onChange} disabled={disabled}>Alterar</button>
      </div>
    </div>
  );
}

const KIND_ICON: Record<SavedPlaceKind, IconName> = { home: "home", work: "briefcase", custom: "pin" };
const KIND_LABEL: Record<"home" | "work", string> = { home: "Casa", work: "Trabalho" };

// Guardar Casa, Trabalho ou um local novo: nome (só nos novos) e morada.
function SavedPlaceEditor({
  kind,
  near,
  onSave,
  onCancel,
}: {
  kind: SavedPlaceKind;
  near: RoutePoint | null;
  onSave: (label: string, point: RoutePoint) => void;
  onCancel: () => void;
}) {
  const nameId = useId();
  const [name, setName] = useState("");
  const title = kind === "custom" ? "Novo local" : `Definir ${KIND_LABEL[kind]}`;
  return (
    <section className="rg-editor" aria-label={title}>
      <header>
        <strong>{title}</strong>
        <button type="button" className="rg-link" onClick={onCancel}>Cancelar</button>
      </header>
      {kind === "custom" && (
        <div className="rg-point">
          <label className="rg-point-label" htmlFor={nameId}>Nome</label>
          <input
            id={nameId}
            className="rg-input"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder="Ex.: Ginásio, Escola, Pais"
            maxLength={30}
            autoFocus
          />
        </div>
      )}
      <PlaceSearch
        label="Morada"
        near={near}
        autoFocus={kind !== "custom"}
        onPick={(point) => onSave(kind === "custom" ? name || point.label : KIND_LABEL[kind], point)}
      />
    </section>
  );
}

interface RouteGuardPanelProps {
  guard: RouteGuardState;
  /** Conta: os locais guardados ficam separados por conta neste dispositivo. */
  accountId: number | string;
  /** Telemóvel: fecha o painel para ver o percurso no mapa. */
  onShowOnMap?: () => void;
}

export default function RouteGuardPanel({ guard, accountId, onShowOnMap }: RouteGuardPanelProps) {
  const {
    vehicleOrigin, useVehicleOrigin, setUseVehicleOrigin, origin, setOrigin, destination, setDestination,
    avoidTolls, setAvoidTolls, result, selectedId, select, calculating, error, canCalculate, calculate, clear,
  } = guard;
  const [places, setPlaces] = useState<SavedPlace[]>(() => loadSavedPlaces(accountId));
  const [editing, setEditing] = useState<SavedPlaceKind | null>(null);
  const [managing, setManaging] = useState(false);
  const [storageWarning, setStorageWarning] = useState(false);
  const [syncWarning, setSyncWarning] = useState(false);

  const vehicleOriginActive = useVehicleOrigin && vehicleOrigin !== null;
  const fastest = result ? fastestRouteId(result.routes) : null;
  const selected = result?.routes.find((route) => route.id === selectedId) ?? null;
  const busy = calculating;
  const near = guard.effectiveOrigin ?? vehicleOrigin;

  // A conta é a fonte (aparece em todos os dispositivos); a cópia local serve de reserva sem rede.
  // Na primeira vez, o que estava guardado só neste dispositivo passa para a conta.
  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const remote = await fetchSavedPlaces();
        if (!alive) return;
        const local = loadSavedPlaces(accountId);
        if (remote.length === 0 && local.length > 0) {
          const migrated = await saveSavedPlaces(local);
          if (alive) setPlaces(migrated);
        } else {
          setPlaces(remote);
          storeSavedPlaces(accountId, remote);
        }
      } catch {
        // Sem rede ou sem servidor: fica a cópia local.
      }
    })();
    return () => { alive = false; };
  }, [accountId]);

  // Dois locais eliminados de seguida: o segundo parte da lista já sem o primeiro.
  const placesRef = useRef(places);
  useEffect(() => { placesRef.current = places; }, [places]);

  function persist(next: SavedPlace[]) {
    placesRef.current = next;
    setPlaces(next);
    setStorageWarning(!storeSavedPlaces(accountId, next));
    saveSavedPlaces(next)
      .then((saved) => { setPlaces(saved); storeSavedPlaces(accountId, saved); setSyncWarning(false); })
      .catch(() => setSyncWarning(true));
  }

  // Um atalho guardado calcula logo o percurso até lá.
  function goTo(point: RoutePoint) {
    setManaging(false);
    void calculate(point);
  }

  function pickDestination(point: RoutePoint) {
    setDestination(point);
    clear();
  }

  function saveEditing(label: string, point: RoutePoint) {
    if (!editing) return;
    persist(upsertPlace(places, editing, label, point));
    setEditing(null);
    goTo(point);
  }

  const home = findKind(places, "home");
  const work = findKind(places, "work");
  const custom = places.filter((place) => place.kind === "custom");

  return (
    <div className="rg-panel">
      {destination ? (
        <ChosenPoint label="Destino" point={destination} onChange={() => { setDestination(null); clear(); }} disabled={busy} />
      ) : (
        <PlaceSearch label="Para onde?" hideLabel placeholder="Para onde?" onPick={pickDestination} near={near} disabled={busy} />
      )}

      <div className="rg-chips" role="group" aria-label="Locais guardados">
        {([["home", home], ["work", work]] as const).map(([kind, place]) => (
          <span key={kind} className="rg-chip-wrap">
            <button
              type="button"
              className="rg-chip"
              onClick={() => (place ? goTo(place.point) : setEditing(kind))}
              disabled={busy}
              title={place ? `${place.point.label}${place.point.detail ? `, ${place.point.detail}` : ""}` : `Definir ${KIND_LABEL[kind]}`}
            >
              <Icon name={KIND_ICON[kind]} size={16} />
              <span>{KIND_LABEL[kind]}</span>
            </button>
          </span>
        ))}
        {custom.map((place) => (
          <span key={place.id} className="rg-chip-wrap">
            <button type="button" className="rg-chip" onClick={() => goTo(place.point)} disabled={busy} title={place.point.detail ?? place.point.label}>
              <Icon name="pin" size={16} />
              <span>{place.label}</span>
            </button>
          </span>
        ))}
        {canAddCustom(places) && (
          <button type="button" className="rg-chip rg-chip-new" onClick={() => setEditing("custom")} disabled={busy}>
            <Icon name="plus" size={16} />
            <span>Novo</span>
          </button>
        )}
        {places.length > 0 && (
          <button type="button" className="rg-link" onClick={() => setManaging((value) => !value)} aria-pressed={managing}>
            {managing ? "Concluir" : "Gerir"}
          </button>
        )}
      </div>
      {managing && (
        <>
          <p className="sw-tip">Arraste um local para a esquerda para o eliminar.</p>
          <ul className="rg-manage">
            {places.map((place) => (
              <li key={place.id}>
                <SwipeRow
                  action={{
                    label: "Eliminar",
                    doneLabel: "Local eliminado",
                    icon: "trash",
                    tone: "danger",
                    run: () => persist(removePlace(placesRef.current, place.id)),
                  }}
                >
                  <div className="rg-manage-row">
                    <Icon name={KIND_ICON[place.kind]} size={18} />
                    <span>
                      <strong>{place.kind === "custom" ? place.label : KIND_LABEL[place.kind]}</strong>
                      <small>{place.point.label}</small>
                    </span>
                    <button
                      type="button"
                      className="rg-manage-remove"
                      aria-label={`Eliminar ${place.kind === "custom" ? place.label : KIND_LABEL[place.kind]}`}
                      onClick={() => persist(removePlace(placesRef.current, place.id))}
                    >
                      ×
                    </button>
                  </div>
                </SwipeRow>
              </li>
            ))}
          </ul>
        </>
      )}
      {storageWarning && <p className="cc-field-help">Este dispositivo não deixou guardar: o local fica só até fechar a app.</p>}
      {syncWarning && <p className="cc-field-help">Sem ligação: o local ficou só neste dispositivo e passa para a conta na próxima alteração com rede.</p>}

      {editing && (
        <SavedPlaceEditor kind={editing} near={near} onSave={saveEditing} onCancel={() => setEditing(null)} />
      )}

      <div className="rg-point">
        <span className="rg-point-label">Partida</span>
        <div className="cc-segmented rg-origin-choice" role="group" aria-label="Partida">
          <button
            type="button"
            aria-pressed={vehicleOriginActive}
            disabled={!vehicleOrigin || busy}
            onClick={() => { setUseVehicleOrigin(true); clear(); }}
          >
            Posição do veículo
          </button>
          <button
            type="button"
            aria-pressed={!vehicleOriginActive}
            disabled={busy}
            onClick={() => { setUseVehicleOrigin(false); clear(); }}
          >
            Outra morada
          </button>
        </div>
        {!vehicleOrigin && <p className="cc-field-help">Sem posição válida do veículo: escolha uma morada de partida.</p>}
      </div>

      {!vehicleOriginActive && (origin ? (
        <ChosenPoint label="Morada de partida" point={origin} onChange={() => { setOrigin(null); clear(); }} disabled={busy} />
      ) : (
        <PlaceSearch label="Morada de partida" onPick={(point) => { setOrigin(point); clear(); }} near={vehicleOrigin} disabled={busy} />
      ))}

      <label className="rg-check">
        <input
          type="checkbox"
          checked={avoidTolls}
          onChange={(event) => { setAvoidTolls(event.target.checked); clear(); }}
          disabled={busy}
        />
        <span>Evitar portagens</span>
      </label>

      <button type="button" className="cc-primary-button" onClick={() => void calculate()} disabled={!canCalculate}>
        {calculating ? "A calcular..." : "Calcular percursos"}
      </button>

      {error && (
        <div className="cc-dialog-error" role="alert">
          <p>{error}</p>
        </div>
      )}

      {result && (
        <section className="rg-result" aria-label="Percursos encontrados">
          <ul className="rg-routes">
            {result.routes.map((route, index) => {
              const difference = compareToFastest(route, result.routes);
              return (
                <li key={route.id}>
                  <button type="button" className="rg-route" aria-pressed={route.id === selectedId} onClick={() => select(route.id)}>
                    <span className="rg-route-head">
                      <strong>Percurso {index + 1}</strong>
                      {route.id === fastest && result.routes.length > 1 && <span className="rg-tag">Mais rápido</span>}
                      {difference && <span className="rg-diff">{difference}</span>}
                    </span>
                    <span className="rg-route-main">
                      {formatRouteDuration(route.durationS)} · {formatRouteDistance(route.distanceM)}
                    </span>
                    <span className="rg-route-meta">{describeTolls(route.tolls)}</span>
                  </button>
                </li>
              );
            })}
          </ul>

          <div className="rg-actions">
            {onShowOnMap && <button type="button" className="cc-button" onClick={onShowOnMap}>Ver no mapa</button>}
            <button type="button" className="cc-button" onClick={clear}>Limpar percurso</button>
          </div>

          {selected && selected.instructions.length > 0 && (
            <details className="rg-steps">
              <summary>Instruções ({selected.instructions.length})</summary>
              <ol>
                {selected.instructions.map((step, index) => (
                  <li key={index}>
                    <span>{step.text}</span>
                    {step.distanceM > 0 && <span className="rg-step-distance">{formatRouteDistance(step.distanceM)}</span>}
                  </li>
                ))}
              </ol>
            </details>
          )}

          <ul className="rg-notes">
            {result.limitations
              .filter((item) => item.code !== "NO_ALTERNATIVES_FOUND" || result.routes.length === 1)
              .map((item) => <li key={item.code}>{item.message}</li>)}
          </ul>
          <p className="rg-attribution">{result.attribution}</p>
        </section>
      )}
    </div>
  );
}
