// Registo das ligações abertas de cada dispositivo e difusão da revogação entre instâncias
// (correção M7).
//
// O fecho das ligações é uma otimização: mesmo que uma ligação fique aberta (difusão perdida,
// Redis em baixo), tudo o que ela enviar depois da revogação confirmada é recusado pela base de
// dados (REVOKED). O registo só faz com que as ligações se fechem depressa.

import { EventEmitter } from "events";
import { randomUUID } from "crypto";
import type Redis from "ioredis";
import { revocationEvents, type ConnCtx } from "./device-session.service";

export interface RevokedEvent {
  deviceId: number;
  keyId: number;
  revocationVersion: number;
  origin?: string;
}

export class ConnectionRegistry {
  private readonly byDevice = new Map<number, Map<string, () => void>>();
  private readonly onRevoked = (e: RevokedEvent) => { this.closeDevice(e.deviceId); };

  constructor(private readonly events: EventEmitter = revocationEvents) {
    events.on("revoked", this.onRevoked);
  }

  // Devolve a função que retira a ligação do registo (para chamar quando o socket fecha).
  register(conn: ConnCtx, close: () => void): () => void {
    let m = this.byDevice.get(conn.deviceId);
    if (!m) { m = new Map(); this.byDevice.set(conn.deviceId, m); }
    m.set(conn.id, close);
    return () => this.unregister(conn.deviceId, conn.id);
  }

  unregister(deviceId: number, connId: string) {
    const m = this.byDevice.get(deviceId);
    if (!m) return;
    m.delete(connId);
    if (m.size === 0) this.byDevice.delete(deviceId);
  }

  closeDevice(deviceId: number): number {
    const m = this.byDevice.get(deviceId);
    if (!m) return 0;
    this.byDevice.delete(deviceId);
    let n = 0;
    for (const close of m.values()) {
      try { close(); n++; } catch (err) {
        console.error("[device-session] falha ao fechar ligação", { deviceId, err: err instanceof Error ? err.message : String(err) });
      }
    }
    return n;
  }

  size(deviceId: number): number {
    return this.byDevice.get(deviceId)?.size ?? 0;
  }

  dispose() {
    this.events.off("revoked", this.onRevoked);
    this.byDevice.clear();
  }
}

// Liga o emissor local de uma instância ao Redis (pub/sub). `pub` e `sub` têm de ser ligações
// diferentes: uma ligação em modo subscribe não pode publicar.
export async function attachRevocationBridge(
  pub: Redis, sub: Redis,
  opts: { channel: string; events?: EventEmitter; instanceId?: string },
): Promise<() => Promise<void>> {
  const events = opts.events ?? revocationEvents;
  const instanceId = opts.instanceId ?? randomUUID();

  const onLocal = (e: RevokedEvent) => {
    if (e.origin && e.origin !== instanceId) return;   // veio de outra instância: não reenviar
    const msg = JSON.stringify({ deviceId: e.deviceId, keyId: e.keyId, revocationVersion: e.revocationVersion, origin: instanceId });
    pub.publish(opts.channel, msg).catch((err: unknown) => {
      console.error("[device-session] difusão da revogação falhou", { deviceId: e.deviceId, err: err instanceof Error ? err.message : String(err) });
    });
  };
  const onMessage = (channel: string, raw: string) => {
    if (channel !== opts.channel) return;
    let e: RevokedEvent;
    try { e = JSON.parse(raw); } catch { return; }
    if (!Number.isInteger(e.deviceId) || e.origin === instanceId) return;
    events.emit("revoked", e);
  };

  await sub.subscribe(opts.channel);
  sub.on("message", onMessage);
  events.on("revoked", onLocal);
  return async () => {
    events.off("revoked", onLocal);
    sub.off("message", onMessage);
    await sub.unsubscribe(opts.channel).catch(() => {});
  };
}
