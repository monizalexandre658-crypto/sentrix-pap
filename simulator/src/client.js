// Cliente HTTP do simulador SentriX.
// Usa fetch nativo (Node 18+) — sem dependências externas.
// Respeita os contratos reais dos endpoints de telemetria.

export class SimulatorClient {
  #token;
  #backendUrl;
  #serial;

  constructor({ token, backendUrl, serial }) {
    this.#token = token;
    this.#backendUrl = backendUrl;
    this.#serial = serial;
  }

  #headers() {
    return {
      "Authorization": `Bearer ${this.#token}`,
      "Content-Type": "application/json",
    };
  }

  async #post(path, body) {
    const url = `${this.#backendUrl}${path}`;
    const res = await fetch(url, {
      method: "POST",
      headers: this.#headers(),
      body: JSON.stringify(body),
    });
    const text = await res.text();
    let json;
    try { json = JSON.parse(text); } catch { json = { raw: text }; }
    return { status: res.status, body: json };
  }

  // POST /api/telemetry/heartbeat
  // deviceTimestamp: janela máxima 15 min no passado
  async heartbeat({ discardedPositions = 0 } = {}) {
    return this.#post("/api/telemetry/heartbeat", {
      deviceTimestamp: new Date().toISOString(),
      discardedPositions,
    });
  }

  // POST /api/telemetry/location
  // positionId: único por dispositivo; latitude/longitude obrigatórios
  async location({ positionId, latitude, longitude, accuracy, speed, heading, hdop, satellites }) {
    const body = {
      deviceSerial:    this.#serial,
      positionId,
      deviceTimestamp: new Date().toISOString(),
      latitude,
      longitude,
    };
    if (accuracy   !== undefined) body.accuracy   = accuracy;
    if (speed      !== undefined) body.speed      = speed;
    if (heading    !== undefined) body.heading    = heading;
    if (hdop       !== undefined) body.hdop       = hdop;
    if (satellites !== undefined) body.satellites = satellites;
    return this.#post("/api/telemetry/location", body);
  }

  // POST /api/telemetry/sync-events
  // events: array de até 100 eventos; idempotente por eventId
  async syncEvents(events) {
    return this.#post("/api/telemetry/sync-events", {
      protocolVersion: "1.0",
      events,
    });
  }
}
