import type { Vehicle } from "../../types/vehicle";
import BrandLogo from "./BrandLogo";
import VehicleMiniMap from "./VehicleMiniMap";

interface VehicleMenuProps {
  vehicles: Vehicle[];
  activeVehicleId: number;
  onSelect: (vehicleId: number) => void;
  onAdd: () => void;
}

export default function VehicleMenu({ vehicles, activeVehicleId, onSelect, onAdd }: VehicleMenuProps) {
  return (
    <div className="tx-vehicle-list">
      <div className="cc-selector" role="group" aria-label="Selecionar veículo">
        {vehicles.map((vehicle) => (
          <button
            key={vehicle.id}
            type="button"
            className="cc-selector-item vm-item"
            aria-pressed={vehicle.id === activeVehicleId}
            onClick={() => onSelect(vehicle.id)}
          >
            <VehicleMiniMap vehicleId={vehicle.id} />
            <span className="vm-info">
              <BrandLogo brand={vehicle.brand} size="small" />
              <span className="cc-selector-name">{vehicle.nickname || `${vehicle.brand} ${vehicle.model}`}</span>
              <span className="cc-selector-plate">{vehicle.plate}</span>
            </span>
          </button>
        ))}
      </div>

      <p className="vm-attribution">Mapas © OpenStreetMap</p>

      <button type="button" className="cc-primary-button" onClick={onAdd}>
        Adicionar veículo
      </button>
    </div>
  );
}
