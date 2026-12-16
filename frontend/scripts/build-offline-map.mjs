// Guarda a zona do mapa de reserva como ficheiros do site. Correr com: npm run build:offline-map
// Dados: OpenStreetMap, através das compilações do Protomaps. Só transfere os blocos da zona indicada.
import { mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { PMTiles } from "pmtiles";

// Manter igual a OFFLINE_BOUNDS em src/lib/offlineMap.ts.
const BOUNDS = { west: -8.72, south: 41.1, east: -8.54, north: 41.21 };
const BUILD = process.argv[2] ?? "20261104";
const MAX_ZOOM = 15;
const CONCURRENCY = 4;

const output = join(dirname(fileURLToPath(import.meta.url)), "..", "public", "maps", "porto");

function tileX(longitude, zoom) {
  return Math.floor(((longitude + 180) / 360) * 2 ** zoom);
}

function tileY(latitude, zoom) {
  const radians = (latitude * Math.PI) / 180;
  return Math.floor(((1 - Math.asinh(Math.tan(radians)) / Math.PI) / 2) * 2 ** zoom);
}

const tiles = [];
for (let z = 0; z <= MAX_ZOOM; z++) {
  for (let x = tileX(BOUNDS.west, z); x <= tileX(BOUNDS.east, z); x++) {
    for (let y = tileY(BOUNDS.north, z); y <= tileY(BOUNDS.south, z); y++) {
      tiles.push({ z, x, y });
    }
  }
}

const archive = new PMTiles(`https://build.protomaps.com/${BUILD}.pmtiles`);
await rm(output, { recursive: true, force: true });

let saved = 0;
let bytes = 0;

async function worker() {
  for (let tile = tiles.pop(); tile; tile = tiles.pop()) {
    const result = await archive.getZxy(tile.z, tile.x, tile.y);
    if (!result) continue;

    const directory = join(output, String(tile.z), String(tile.x));
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, `${tile.y}.mvt`), new Uint8Array(result.data));
    saved++;
    bytes += result.data.byteLength;
  }
}

const total = tiles.length;
await Promise.all(Array.from({ length: CONCURRENCY }, worker));
console.log(`Guardados ${saved} de ${total} blocos (${(bytes / 1024 / 1024).toFixed(1)} MB), compilação ${BUILD}.`);
