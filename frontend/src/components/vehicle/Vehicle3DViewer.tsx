import { useEffect, useRef } from "react";
import {
  ACESFilmicToneMapping,
  AmbientLight,
  Box3,
  CanvasTexture,
  Color,
  DirectionalLight,
  Group,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  PerspectiveCamera,
  PlaneGeometry,
  PMREMGenerator,
  SRGBColorSpace,
  Scene,
  Sprite,
  Vector3,
  WebGLRenderer,
  type Material,
} from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { useTheme } from "../../lib/theme";
import { buildVehicle } from "../../lib/vehicleGeometry";
import type { VehicleShape } from "../../lib/vehicleShape";
import { applyXray, createXrayFloor, tintXray, type XrayParts } from "../../lib/vehicleXray";

const BODY_MATERIAL_NAME = "SentrixBody";
const AUTO_ROTATE_SPEED = 1.1;
const RESUME_DELAY_MS = 3500;
const SPEED_EASING = 0.03;
const MAX_PIXEL_RATIO = 1.5;
const BASE_CAMERA_DISTANCE = 8.4;
const XRAY_CAMERA_DISTANCE = 8;

function applyBodyColor(model: Group, color: string) {
  model.traverse((node) => {
    if (!(node instanceof Mesh)) return;
    const materials: Material[] = Array.isArray(node.material) ? node.material : [node.material];
    for (const material of materials) {
      if (material.name === BODY_MATERIAL_NAME && material instanceof MeshStandardMaterial) {
        material.color = new Color(color);
      }
    }
  });
}

// Sombra suave por baixo do carro: sem ela, o modelo parece flutuar.
function createGroundShadow(width: number, depth: number): Mesh {
  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 128;
  const context = canvas.getContext("2d");
  if (context) {
    const gradient = context.createRadialGradient(64, 64, 0, 64, 64, 64);
    gradient.addColorStop(0, "rgba(0, 0, 0, 0.75)");
    gradient.addColorStop(0.55, "rgba(0, 0, 0, 0.35)");
    gradient.addColorStop(1, "rgba(0, 0, 0, 0)");
    context.fillStyle = gradient;
    context.fillRect(0, 0, 128, 128);
  }
  const texture = new CanvasTexture(canvas);
  const shadow = new Mesh(
    new PlaneGeometry(width * 1.25, depth * 1.6),
    new MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false }),
  );
  shadow.rotation.x = -Math.PI / 2;
  return shadow;
}

// Reflexo no chão polido do estúdio: o modelo espelhado por baixo do chão, com materiais muito esbatidos.
// (Partilha a geometria; só os materiais são cópias, para a transparência não afetar o carro.)
function createFloorReflection(model: Group, floorY: number): Group {
  const mirror = model.clone(true);
  mirror.name = "FloorReflection";
  mirror.scale.y = -1;
  mirror.position.y = 2 * floorY;
  mirror.traverse((node) => {
    if (!(node instanceof Mesh)) return;
    const fade = (material: Material) => {
      const copy = material.clone();
      copy.transparent = true;
      copy.opacity = 0.11;
      copy.depthWrite = false;
      return copy;
    };
    node.material = Array.isArray(node.material) ? node.material.map(fade) : fade(node.material);
    node.renderOrder = -1;
  });
  return mirror;
}

function disposeModel(model: Group) {
  model.traverse((node) => {
    if (node instanceof Sprite) {
      node.material.map?.dispose();
      node.material.dispose();
      return;
    }
    if (!(node instanceof Mesh)) return;
    node.geometry.dispose();
    const materials: Material[] = Array.isArray(node.material) ? node.material : [node.material];
    materials.forEach((material) => {
      if (material instanceof MeshBasicMaterial) material.map?.dispose();
      material.dispose();
    });
  });
}

/** Ponto do carro a que uma etiqueta se liga: frações do tamanho do modelo, a partir do centro (−0,5 a 0,5). */
export interface VehicleAnchor {
  id: string;
  at: [number, number, number];
  /** No raio-X, a etiqueta liga-se à própria peça em vez deste ponto. */
  part?: keyof XrayParts;
}

/** Onde esse ponto aparece no ecrã (coordenadas da janela), em cada imagem desenhada. */
export interface VehicleAnchorPoint {
  id: string;
  x: number;
  y: number;
}

interface Vehicle3DViewerProps {
  // Ficheiro com o modelo próprio do veículo, quando existe.
  modelUrl?: string;
  // Proporções do veículo real: o modelo é construído no navegador quando não há ficheiro.
  shape?: VehicleShape;
  label: string;
  color: string;
  /** Carroçaria de vidro com a mecânica e as peças da SentriX à vista. */
  xray?: boolean;
  /** Parado de três quartos, mais perto e sem rodar sozinho (continua a poder rodar-se com o dedo). */
  still?: boolean;
  onUnavailable: () => void;
  /** Pontos do carro a acompanhar; a posição de cada um no ecrã vai para onAnchors a cada imagem. */
  anchors?: VehicleAnchor[];
  onAnchors?: (points: VehicleAnchorPoint[]) => void;
}

export default function Vehicle3DViewer({ modelUrl, shape, label, color, xray = false, still = false, onUnavailable, anchors, onAnchors }: Vehicle3DViewerProps) {
  // Muda só quando as proporções mudam, não a cada nova renderização do componente.
  const shapeKey = shape ? JSON.stringify(shape) : "";
  // O raio-X tem um estúdio para cada tema; mudar de tema volta a montar a cena.
  const light = useTheme() === "light" && xray;
  const containerRef = useRef<HTMLDivElement>(null);
  const modelRef = useRef<Group | null>(null);
  const requestRenderRef = useRef<() => void>(() => undefined);
  const colorRef = useRef(color);
  // Em refs: mudar as etiquetas não reconstrói a cena 3D.
  const anchorsRef = useRef(anchors);
  const onAnchorsRef = useRef(onAnchors);
  anchorsRef.current = anchors;
  onAnchorsRef.current = onAnchors;

  useEffect(() => {
    colorRef.current = color;
    if (modelRef.current) {
      if (xray) tintXray(modelRef.current, color, light);
      else applyBodyColor(modelRef.current, color);
      requestRenderRef.current();
    }
  }, [color, xray, light]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let renderer: WebGLRenderer;
    try {
      renderer = new WebGLRenderer({ antialias: true, alpha: true, powerPreference: "low-power" });
    } catch {
      onUnavailable();
      return;
    }

    const reducedMotion = still || window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, MAX_PIXEL_RATIO));
    renderer.outputColorSpace = SRGBColorSpace;
    renderer.toneMapping = ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    container.appendChild(renderer.domElement);

    const scene = new Scene();
    // Um estúdio virtual dá reflexos à pintura, aos vidros e aos cromados, como num carro real.
    const pmrem = new PMREMGenerator(renderer);
    const environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();
    scene.environment = environment;
    scene.environmentIntensity = xray && !light ? 0.55 : 0.9;
    const camera = new PerspectiveCamera(32, 1, 0.1, 100);
    // Tamanho do modelo já centrado na origem (fica conhecido quando o modelo aparece).
    const modelSize = new Vector3();
    if (still) camera.position.set(6.2, 2.8, -6);
    else camera.position.set(6.2, 2.5, 6.2);
    // Num espaço estreito a câmara recua para o carro não ficar cortado dos lados. Parado, enquadra o próprio carro.
    function frameCamera() {
      const base = still && modelSize.x > 0 ? Math.max(modelSize.x * 1.72, modelSize.y * 4) : xray ? XRAY_CAMERA_DISTANCE : BASE_CAMERA_DISTANCE;
      camera.position.setLength(base * Math.max(1, (still ? 1.375 : 1.5) / camera.aspect));
    }

    scene.add(new AmbientLight(xray ? 0xffffff : 0xbfd4ff, 0.35));
    const key = new DirectionalLight(0xffffff, xray ? 1 : 2.2);
    key.position.set(5, 8, 6);
    const rim = new DirectionalLight(xray ? 0xffffff : 0x5b9dff, xray ? 1.2 : 2.4);
    rim.position.set(-6, 3, -6);
    // Luzes de contorno: destacam os veículos escuros do fundo escuro.
    const fillFront = new DirectionalLight(0xffffff, xray ? 0.4 : 0.8);
    fillFront.position.set(7, 2.5, -2);
    const fillBack = new DirectionalLight(0xffffff, xray ? 0.4 : 0.8);
    fillBack.position.set(-7, 2.5, 3);
    scene.add(key, rim, fillFront, fillBack);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enablePan = false;
    controls.enableZoom = false;
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.minPolarAngle = Math.PI * 0.2;
    controls.maxPolarAngle = Math.PI * 0.5;
    controls.autoRotate = !reducedMotion;
    controls.autoRotateSpeed = reducedMotion ? 0 : AUTO_ROTATE_SPEED;

    // O OrbitControls bloqueia todos os gestos; assim um gesto vertical continua a deslocar a página.
    renderer.domElement.style.touchAction = "pan-y";

    let targetSpeed = reducedMotion ? 0 : AUTO_ROTATE_SPEED;
    let resumeTimer = 0;
    let frameId = 0;
    let interacting = false;
    let visible = true;
    let settledFrames = 0;
    let disposed = false;
    const projected = new Vector3();
    let parts: XrayParts | null = null;

    // As etiquetas seguem o carro enquanto ele roda: cada ponto é projetado com a mesma câmara da imagem.
    function reportAnchors() {
      const list = anchorsRef.current;
      const report = onAnchorsRef.current;
      if (!list || !report || !modelRef.current || !container) return;
      const rect = container.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;
      report(
        list.map(({ id, at, part }) => {
          if (part && parts && modelRef.current) projected.copy(parts[part]).add(modelRef.current.position);
          else projected.set(at[0] * modelSize.x, at[1] * modelSize.y, at[2] * modelSize.z);
          projected.project(camera);
          return {
            id,
            x: rect.left + ((projected.x + 1) / 2) * rect.width,
            y: rect.top + ((1 - projected.y) / 2) * rect.height,
          };
        }),
      );
    }

    function renderFrame() {
      frameId = 0;
      if (disposed) return;

      controls.autoRotateSpeed += (targetSpeed - controls.autoRotateSpeed) * SPEED_EASING;
      const moved = controls.update();
      renderer.render(scene, camera);
      reportAnchors();

      const rotating = Math.abs(controls.autoRotateSpeed) > 0.01;
      settledFrames = moved || rotating || interacting ? 0 : settledFrames + 1;

      // Parado (e sem animação) não gasta bateria nem GPU.
      if (visible && !document.hidden && settledFrames < 10) schedule();
    }

    function schedule() {
      if (frameId === 0) frameId = requestAnimationFrame(renderFrame);
    }

    requestRenderRef.current = () => {
      settledFrames = 0;
      schedule();
    };

    function handleStart() {
      interacting = true;
      // Para de imediato; só a retoma é gradual.
      targetSpeed = 0;
      controls.autoRotateSpeed = 0;
      window.clearTimeout(resumeTimer);
      requestRenderRef.current();
    }

    function handleEnd() {
      interacting = false;
      window.clearTimeout(resumeTimer);
      if (!reducedMotion) {
        resumeTimer = window.setTimeout(() => {
          targetSpeed = AUTO_ROTATE_SPEED;
          requestRenderRef.current();
        }, RESUME_DELAY_MS);
      }
      requestRenderRef.current();
    }

    controls.addEventListener("start", handleStart);
    controls.addEventListener("end", handleEnd);
    controls.addEventListener("change", () => requestRenderRef.current());

    const resizeObserver = new ResizeObserver(() => {
      const { clientWidth, clientHeight } = container;
      if (clientWidth === 0 || clientHeight === 0) return;
      renderer.setSize(clientWidth, clientHeight, false);
      camera.aspect = clientWidth / clientHeight;
      frameCamera();
      camera.updateProjectionMatrix();
      requestRenderRef.current();
    });
    resizeObserver.observe(container);

    const intersectionObserver = new IntersectionObserver(([entry]) => {
      visible = entry.isIntersecting;
      if (visible) requestRenderRef.current();
    });
    intersectionObserver.observe(container);

    function handleVisibility() {
      if (!document.hidden) requestRenderRef.current();
    }
    document.addEventListener("visibilitychange", handleVisibility);

    function handleContextLost(event: Event) {
      event.preventDefault();
      onUnavailable();
    }
    renderer.domElement.addEventListener("webglcontextlost", handleContextLost);

    function showModel(model: Group) {
        const bounds = new Box3().setFromObject(model);
        const center = bounds.getCenter(new Vector3());
        const size = bounds.getSize(new Vector3());
        modelSize.copy(size);
        frameCamera();
        if (xray) {
          parts = applyXray(model, colorRef.current, shapeKey && !modelUrl ? (JSON.parse(shapeKey) as VehicleShape) : undefined, light);
          model.add(createXrayFloor(model, bounds.min.y, size.x, light));
          tintXray(model, colorRef.current, light);
          model.position.sub(center);
          scene.add(model);
          modelRef.current = model;
          requestRenderRef.current();
          return;
        }
        model.position.sub(center);
        // Reflexo (antes da sombra, para não a copiar); vai com o modelo, dentro do mesmo grupo.
        model.add(createFloorReflection(model, bounds.min.y));
        // O modelo vai rodar com a sombra, por isso fica dentro do mesmo grupo.
        const shadow = createGroundShadow(size.x, size.z);
        shadow.position.set(center.x, bounds.min.y + 0.005, center.z);
        model.add(shadow);
        applyBodyColor(model, colorRef.current);
        scene.add(model);
        modelRef.current = model;
        requestRenderRef.current();
    }

    if (modelUrl) {
      new GLTFLoader().load(
        modelUrl,
        (gltf) => {
          if (disposed) {
            disposeModel(gltf.scene);
            return;
          }
          showModel(gltf.scene);
        },
        undefined,
        () => {
          if (!disposed) onUnavailable();
        },
      );
    } else if (shapeKey) {
      try {
        showModel(buildVehicle(JSON.parse(shapeKey) as VehicleShape));
      } catch {
        onUnavailable();
      }
    }

    return () => {
      disposed = true;
      cancelAnimationFrame(frameId);
      window.clearTimeout(resumeTimer);
      resizeObserver.disconnect();
      intersectionObserver.disconnect();
      document.removeEventListener("visibilitychange", handleVisibility);
      renderer.domElement.removeEventListener("webglcontextlost", handleContextLost);
      controls.dispose();

      if (modelRef.current) {
        disposeModel(modelRef.current);
        modelRef.current = null;
      }

      environment.dispose();
      renderer.dispose();
      renderer.forceContextLoss();
      renderer.domElement.remove();
      requestRenderRef.current = () => undefined;
    };
  }, [modelUrl, shapeKey, xray, still, light, onUnavailable]);

  return (
    <div
      ref={containerRef}
      className="cc-vehicle-3d"
      data-xray={xray ? "" : undefined}
      role="img"
      aria-label={`${label}. Arraste para rodar.`}
    />
  );
}
