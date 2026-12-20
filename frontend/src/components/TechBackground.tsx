import { useEffect, useRef } from "react";
import "./TechBackground.css";

type Point = { x: number; y: number };
type Route = { points: Point[]; lengths: number[]; total: number };
type Car = { route: Route; distance: number; speed: number; sprite: HTMLCanvasElement };

const TAU = Math.PI * 2;
const FRAME_MS = 33;
const SWEEP_PERIOD_MS = 9000;
const SPRITE_HALF_WIDTH = 32;
const SPRITE_HALF_HEIGHT = 16;
const SPRITE_RESOLUTION = 3;

// Carro visto de cima, a apontar para +x; pré-desenhado para não repetir o desenho em cada frame.
function buildCarSprite(body: string, roof: string): HTMLCanvasElement {
  const sprite = document.createElement("canvas");
  sprite.width = SPRITE_HALF_WIDTH * 2 * SPRITE_RESOLUTION;
  sprite.height = SPRITE_HALF_HEIGHT * 2 * SPRITE_RESOLUTION;
  const c = sprite.getContext("2d");
  if (!c) return sprite;
  c.scale(SPRITE_RESOLUTION, SPRITE_RESOLUTION);
  c.translate(SPRITE_HALF_WIDTH, SPRITE_HALF_HEIGHT);

  const halo = c.createRadialGradient(0, 0, 2, 0, 0, 15);
  halo.addColorStop(0, "rgba(56,189,248,0.32)");
  halo.addColorStop(1, "rgba(56,189,248,0)");
  c.fillStyle = halo;
  c.beginPath();
  c.arc(0, 0, 15, 0, TAU);
  c.fill();

  const beam = c.createLinearGradient(9, 0, 30, 0);
  beam.addColorStop(0, "rgba(190,240,255,0.42)");
  beam.addColorStop(1, "rgba(190,240,255,0)");
  c.fillStyle = beam;
  c.beginPath();
  c.moveTo(8.5, -3.6);
  c.lineTo(30, -8);
  c.lineTo(30, 8);
  c.lineTo(8.5, 3.6);
  c.closePath();
  c.fill();

  c.fillStyle = body;
  c.strokeStyle = "rgba(215,245,255,0.95)";
  c.lineWidth = 0.7;
  c.beginPath();
  c.roundRect(-9, -4.5, 18, 9, 3);
  c.fill();
  c.stroke();

  c.fillStyle = "rgba(5,14,30,0.88)";
  c.beginPath();
  c.roundRect(-4.5, -3.4, 9, 6.8, 1.8);
  c.fill();

  c.fillStyle = roof;
  c.beginPath();
  c.roundRect(-2.8, -2.5, 4.6, 5, 1.2);
  c.fill();

  c.fillStyle = "#f4fcff";
  c.fillRect(7.6, -3.7, 1.3, 1.8);
  c.fillRect(7.6, 1.9, 1.3, 1.8);

  c.fillStyle = "#ff5a6a";
  c.fillRect(-8.9, -3.7, 1, 1.8);
  c.fillRect(-8.9, 1.9, 1, 1.8);

  return sprite;
}

function seededRandom(seed: number) {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildRoutes(width: number, height: number): Route[] {
  const random = seededRandom(1165);
  const count = Math.max(9, Math.min(24, Math.round((width * height) / 70000)));
  const margin = 60;
  const routes: Route[] = [];
  const junctions: Point[] = [];

  for (let i = 0; i < count; i++) {
    const branch = junctions.length > 0 && random() < 0.4;
    let current: Point;
    let heading: number;

    if (branch) {
      current = junctions[Math.floor(random() * junctions.length)];
      heading = Math.floor(random() * 8);
    } else {
      const edge = Math.floor(random() * 4);
      current =
        edge === 0 ? { x: random() * width, y: -margin }
        : edge === 1 ? { x: width + margin, y: random() * height }
        : edge === 2 ? { x: random() * width, y: height + margin }
        : { x: -margin, y: random() * height };
      heading = [2, 4, 6, 0][edge];
    }

    const points: Point[] = [current];
    const steps = 4 + Math.floor(random() * 6);

    for (let step = 0; step < steps; step++) {
      const length = 90 + random() * 230;
      const angle = (heading * Math.PI) / 4;
      const next = {
        x: current.x + Math.cos(angle) * length,
        y: current.y + Math.sin(angle) * length,
      };
      points.push(next);
      if (random() < 0.45) junctions.push(next);
      current = next;
      if (next.x < -margin || next.x > width + margin || next.y < -margin || next.y > height + margin) break;
      const turn = random();
      if (turn < 0.3) heading = (heading + 1) % 8;
      else if (turn < 0.6) heading = (heading + 7) % 8;
    }

    const lengths = points.slice(1).map((p, index) => Math.hypot(p.x - points[index].x, p.y - points[index].y));
    routes.push({ points, lengths, total: lengths.reduce((sum, value) => sum + value, 0) });
  }

  return routes;
}

function pointAt(route: Route, distance: number): Point {
  let remaining = distance;
  for (let i = 0; i < route.lengths.length; i++) {
    if (remaining <= route.lengths[i]) {
      const ratio = route.lengths[i] === 0 ? 0 : remaining / route.lengths[i];
      const a = route.points[i];
      const b = route.points[i + 1];
      return { x: a.x + (b.x - a.x) * ratio, y: a.y + (b.y - a.y) * ratio };
    }
    remaining -= route.lengths[i];
  }
  return route.points[route.points.length - 1];
}

function radarTarget(width: number, height: number): Point {
  const panels = document.querySelectorAll<HTMLElement>("[data-radar-anchor]");
  for (const panel of panels) {
    const rect = panel.getBoundingClientRect();
    if (rect.width > 0) return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  }
  return width < 760 ? { x: width * 0.5, y: height * 0.2 } : { x: width * 0.8, y: height * 0.26 };
}

function TechBackground() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    const surface: HTMLCanvasElement = canvas;
    const ctx: CanvasRenderingContext2D = context;

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const staticLayer = document.createElement("canvas");
    let width = 0;
    let height = 0;
    let scale = 1;
    let routes: Route[] = [];
    let nodes: Point[] = [];
    let cars: Car[] = [];
    const carSprites = [
      buildCarSprite("#1e6bff", "#5b9dff"),
      buildCarSprite("#0ea5e9", "#7dd3fc"),
      buildCarSprite("#c7dcf5", "#6f8fb5"),
    ];
    let center: Point = { x: 0, y: 0 };
    let radarGoal: Point = center;
    let parallax: Point = { x: 0, y: 0 };
    let pointer: Point = { x: 0, y: 0 };
    let frameId = 0;
    let lastFrame = 0;
    let frameCount = 0;

    function drawStaticLayer() {
      staticLayer.width = surface.width;
      staticLayer.height = surface.height;
      const layer = staticLayer.getContext("2d");
      if (!layer) return;
      layer.scale(scale, scale);

      layer.fillStyle = "rgba(148,190,255,0.09)";
      for (let x = 22; x < width; x += 44) {
        for (let y = 22; y < height; y += 44) layer.fillRect(x, y, 1, 1);
      }

      layer.lineWidth = 1;
      layer.lineJoin = "round";
      layer.strokeStyle = "rgba(96,165,250,0.2)";
      for (const route of routes) {
        layer.beginPath();
        route.points.forEach((p, index) => (index === 0 ? layer.moveTo(p.x, p.y) : layer.lineTo(p.x, p.y)));
        layer.stroke();
      }

      layer.fillStyle = "rgba(125,190,255,0.4)";
      for (const node of nodes) {
        layer.beginPath();
        layer.arc(node.x, node.y, 1.6, 0, TAU);
        layer.fill();
      }
    }

    function resize() {
      width = window.innerWidth;
      height = window.innerHeight;
      scale = Math.min(window.devicePixelRatio || 1, 1.5);
      surface.width = Math.round(width * scale);
      surface.height = Math.round(height * scale);
      routes = buildRoutes(width, height);
      nodes = routes.flatMap((route) => route.points.slice(1, -1));
      cars = routes.flatMap((route, index) => {
        const carsOnRoute = route.total > 700 ? 2 : 1;
        return Array.from({ length: carsOnRoute }, (_, slot) => ({
          route,
          distance: (route.total * (index * 0.37 + 0.1 + slot / carsOnRoute)) % route.total,
          speed: 34 + (index % 5) * 11,
          sprite: carSprites[(index + slot) % carSprites.length],
        }));
      });
      center = radarTarget(width, height);
      drawStaticLayer();
    }

    function drawRadar(now: number) {
      const radius = Math.min(Math.max(width, height) * 0.46, 620);
      const sweep = ((now % SWEEP_PERIOD_MS) / SWEEP_PERIOD_MS) * TAU;
      const wedge = 1.15;

      ctx.lineWidth = 1;
      for (let ring = 1; ring <= 4; ring++) {
        ctx.strokeStyle = `rgba(96,190,255,${0.2 - ring * 0.03})`;
        ctx.beginPath();
        ctx.arc(center.x, center.y, (radius * ring) / 4, 0, TAU);
        ctx.stroke();
      }

      ctx.strokeStyle = "rgba(96,190,255,0.09)";
      ctx.beginPath();
      ctx.moveTo(center.x - radius, center.y);
      ctx.lineTo(center.x + radius, center.y);
      ctx.moveTo(center.x, center.y - radius);
      ctx.lineTo(center.x, center.y + radius);
      ctx.stroke();

      ctx.strokeStyle = "rgba(125,205,255,0.32)";
      ctx.beginPath();
      for (let degree = 0; degree < 360; degree += 10) {
        const angle = (degree * Math.PI) / 180;
        const inner = radius * (degree % 30 === 0 ? 0.47 : 0.485);
        ctx.moveTo(center.x + Math.cos(angle) * inner, center.y + Math.sin(angle) * inner);
        ctx.lineTo(center.x + Math.cos(angle) * radius * 0.5, center.y + Math.sin(angle) * radius * 0.5);
      }
      ctx.stroke();

      ctx.font = "10px 'JetBrains Mono', Consolas, monospace";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = "rgba(160,210,255,0.42)";
      for (let degree = 0; degree < 360; degree += 30) {
        const angle = ((degree - 90) * Math.PI) / 180;
        const label = String(degree).padStart(3, "0");
        ctx.fillText(label, center.x + Math.cos(angle) * radius * 0.525, center.y + Math.sin(angle) * radius * 0.525);
      }

      const gradient = ctx.createConicGradient(sweep - wedge, center.x, center.y);
      gradient.addColorStop(0, "rgba(56,189,248,0)");
      gradient.addColorStop(wedge / TAU, "rgba(56,189,248,0.15)");
      gradient.addColorStop(wedge / TAU + 0.0001, "rgba(56,189,248,0)");
      ctx.fillStyle = gradient;
      ctx.beginPath();
      ctx.arc(center.x, center.y, radius, 0, TAU);
      ctx.fill();

      ctx.strokeStyle = "rgba(125,220,255,0.5)";
      ctx.beginPath();
      ctx.moveTo(center.x, center.y);
      ctx.lineTo(center.x + Math.cos(sweep) * radius, center.y + Math.sin(sweep) * radius);
      ctx.stroke();

      for (const node of nodes) {
        const dx = node.x - center.x;
        const dy = node.y - center.y;
        if (dx * dx + dy * dy > radius * radius) continue;
        const behind = (sweep - Math.atan2(dy, dx) + TAU * 2) % TAU;
        const alpha = Math.max(0, 1 - behind / 2.4);
        if (alpha === 0) continue;
        ctx.fillStyle = `rgba(125,235,255,${alpha * 0.9})`;
        ctx.beginPath();
        ctx.arc(node.x, node.y, 2.4, 0, TAU);
        ctx.fill();
      }
    }

    function drawOrbits(now: number) {
      const orbitRadius = Math.min(Math.max(width, height) * 0.46, 620) * 0.78;
      const orbits = [
        { tilt: -0.42, squash: 0.36, period: 26000, phase: 0 },
        { tilt: 0.62, squash: 0.28, period: 38000, phase: 2.1 },
      ];

      for (const orbit of orbits) {
        ctx.save();
        ctx.translate(center.x, center.y);
        ctx.rotate(orbit.tilt);
        ctx.strokeStyle = "rgba(56,189,248,0.2)";
        ctx.lineWidth = 1;
        ctx.setLineDash([2, 7]);
        ctx.beginPath();
        ctx.ellipse(0, 0, orbitRadius, orbitRadius * orbit.squash, 0, 0, TAU);
        ctx.stroke();
        ctx.setLineDash([]);

        const angle = (now / orbit.period) * TAU + orbit.phase;
        const x = Math.cos(angle) * orbitRadius;
        const y = Math.sin(angle) * orbitRadius * orbit.squash;
        ctx.fillStyle = "rgba(56,189,248,0.16)";
        ctx.beginPath();
        ctx.arc(x, y, 9, 0, TAU);
        ctx.fill();
        ctx.fillStyle = "rgba(190,240,255,0.95)";
        ctx.beginPath();
        ctx.arc(x, y, 2.4, 0, TAU);
        ctx.fill();
        ctx.restore();
      }
    }

    function drawCars(deltaSeconds: number) {
      const trailStart = 9;
      const trailLength = 48;
      const trailSteps = 8;
      const fadeDistance = 30;
      const turnSpan = 9;
      ctx.lineWidth = 1.4;
      ctx.lineCap = "round";

      for (const car of cars) {
        car.distance = (car.distance + car.speed * deltaSeconds) % car.route.total;
        const { route, distance } = car;
        const fade = Math.min(1, Math.min(distance, route.total - distance) / fadeDistance);

        for (let step = 0; step < trailSteps; step++) {
          const from = distance - trailStart - (trailLength * step) / trailSteps;
          const to = distance - trailStart - (trailLength * (step + 1)) / trailSteps;
          if (to < 0) break;
          const a = pointAt(route, from);
          const b = pointAt(route, to);
          ctx.strokeStyle = `rgba(96,205,255,${0.42 * fade * (1 - step / trailSteps)})`;
          ctx.beginPath();
          ctx.moveTo(a.x, a.y);
          ctx.lineTo(b.x, b.y);
          ctx.stroke();
        }

        // Direção medida à frente e atrás do carro, para ele virar suavemente nas curvas.
        const position = pointAt(route, distance);
        const ahead = pointAt(route, distance + turnSpan);
        const behind = pointAt(route, Math.max(0, distance - turnSpan));

        ctx.save();
        ctx.globalAlpha = fade;
        ctx.translate(position.x, position.y);
        ctx.rotate(Math.atan2(ahead.y - behind.y, ahead.x - behind.x));
        ctx.drawImage(
          car.sprite,
          -SPRITE_HALF_WIDTH,
          -SPRITE_HALF_HEIGHT,
          SPRITE_HALF_WIDTH * 2,
          SPRITE_HALF_HEIGHT * 2,
        );
        ctx.restore();
      }
    }

    function draw(now: number, deltaSeconds: number) {
      // Janela com largura ou altura 0 (minimizada, painel fechado, impressão): o drawImage de uma tela vazia
      // lança InvalidStateError e parava a animação. Não há nada para desenhar até voltar a ter tamanho.
      if (width <= 0 || height <= 0 || staticLayer.width === 0 || staticLayer.height === 0) return;
      if (frameCount % 15 === 0) radarGoal = radarTarget(width, height);
      frameCount++;
      center = {
        x: center.x + (radarGoal.x - center.x) * 0.06,
        y: center.y + (radarGoal.y - center.y) * 0.06,
      };
      parallax = {
        x: parallax.x + (pointer.x - parallax.x) * 0.05,
        y: parallax.y + (pointer.y - parallax.y) * 0.05,
      };

      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      ctx.clearRect(0, 0, width, height);
      ctx.translate(parallax.x, parallax.y);
      ctx.drawImage(staticLayer, 0, 0, width, height);
      drawRadar(now);
      drawOrbits(now);
      drawCars(deltaSeconds);
    }

    function loop(now: number) {
      frameId = requestAnimationFrame(loop);
      if (now - lastFrame < FRAME_MS) return;
      // Tapado pela abertura: não vale a pena desenhar (ver IntroSplash).
      if (document.documentElement.dataset.sxIntro && lastFrame !== 0) return;
      const deltaSeconds = lastFrame === 0 ? 0 : Math.min((now - lastFrame) / 1000, 0.1);
      lastFrame = now;
      draw(now, deltaSeconds);
    }

    function start() {
      if (reducedMotion || frameId !== 0) return;
      lastFrame = 0;
      frameId = requestAnimationFrame(loop);
    }

    function stop() {
      cancelAnimationFrame(frameId);
      frameId = 0;
    }

    function handleVisibility() {
      if (document.hidden) stop();
      else start();
    }

    function handlePointer(event: PointerEvent) {
      pointer = {
        x: (event.clientX / width - 0.5) * -14,
        y: (event.clientY / height - 0.5) * -14,
      };
    }

    function handleResize() {
      resize();
      radarGoal = center;
      if (reducedMotion) draw(SWEEP_PERIOD_MS * 0.2, 0);
    }

    resize();
    radarGoal = center;

    if (reducedMotion) draw(SWEEP_PERIOD_MS * 0.2, 0);
    else start();

    window.addEventListener("resize", handleResize);
    window.addEventListener("pointermove", handlePointer, { passive: true });
    document.addEventListener("visibilitychange", handleVisibility);

    return () => {
      stop();
      window.removeEventListener("resize", handleResize);
      window.removeEventListener("pointermove", handlePointer);
      document.removeEventListener("visibilitychange", handleVisibility);
    };
  }, []);

  return (
    <div className="tech-bg" aria-hidden="true">
      <div className="tech-bg-aurora" />
      <canvas ref={canvasRef} className="tech-bg-canvas" />
      <div className="tech-bg-veil" />
    </div>
  );
}

export default TechBackground;
