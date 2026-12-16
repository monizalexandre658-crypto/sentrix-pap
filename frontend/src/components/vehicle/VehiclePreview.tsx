import { lazy, Suspense, useCallback, useState } from "react";
import { resolveVehicleColor } from "../../lib/vehicleColor";
import { resolveVehicleModel } from "../../lib/vehicleModel";
import BrandLogo from "./BrandLogo";
import { StaticVehicle } from "./VehicleViewerPanel";

const Vehicle3DViewer = lazy(() => import("./Vehicle3DViewer"));

// Mesma preferência do botão "Ocultar 3D" do centro de controlo.
const HIDE_3D_KEY = "sentrix_hide_vehicle_viewer";

function prefers3dHidden(): boolean {
  try {
    return localStorage.getItem(HIDE_3D_KEY) === "1";
  } catch {
    return false;
  }
}

interface VehiclePreviewProps {
  brand: string;
  model: string;
  color: string;
  year?: string;
}

// Mostra, enquanto o utilizador preenche os dados, o veículo tal como vai aparecer no centro de controlo.
export default function VehiclePreview({ brand, model, color, year }: VehiclePreviewProps) {
  const [hidden] = useState(prefers3dHidden);
  const [unavailable, setUnavailable] = useState(false);
  const handleUnavailable = useCallback(() => setUnavailable(true), []);

  if (!brand.trim()) {
    return (
      <div className="cc-vehicle-preview cc-vehicle-preview-empty">
        <p>Escreva a marca e o modelo para ver o veículo em 3D.</p>
      </div>
    );
  }

  const resolvedColor = resolveVehicleColor(color);
  const vehicleModel = resolveVehicleModel(brand, model, year);
  const show3d = !hidden && !unavailable;

  return (
    <figure className="cc-vehicle-preview">
      <div className="cc-vehicle-preview-stage">
        {show3d ? (
          <Suspense fallback={<StaticVehicle color={resolvedColor} />}>
            <Vehicle3DViewer
              modelUrl={vehicleModel.url}
              shape={vehicleModel.shape}
              label={vehicleModel.label}
              color={resolvedColor}
              onUnavailable={handleUnavailable}
            />
          </Suspense>
        ) : (
          <StaticVehicle color={resolvedColor} />
        )}
      </div>
      <figcaption>
        <span className="cc-vehicle-preview-name">
          <BrandLogo brand={brand} />
          <strong>{[brand.trim(), model.trim()].filter(Boolean).join(" ")}</strong>
        </span>
        <span>{show3d ? vehicleModel.note : "Ilustração genérica: representa a cor, não o veículo real."}</span>
      </figcaption>
    </figure>
  );
}
