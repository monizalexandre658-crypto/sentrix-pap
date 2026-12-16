package pt.sentrix.app;

import java.nio.ByteBuffer;
import java.nio.ByteOrder;
import java.util.UUID;

/**
 * SentriX — protocolo da chave do telemóvel em Java (para o serviço em segundo plano).
 * Igual a frontend/src/lib/phoneKeyProtocol.ts e ao firmware (lib/sxkey/src/sxk_wire.h, sxk_phonekey.h).
 */
public final class PhoneKeyProtocol {
    private PhoneKeyProtocol() {}

    public static final UUID SERVICE = UUID.fromString("7a1c0001-5e3b-4c8a-9d2f-53454e545258");
    public static final UUID CHALLENGE = UUID.fromString("7a1c0002-5e3b-4c8a-9d2f-53454e545258");
    public static final UUID PROOF = UUID.fromString("7a1c0003-5e3b-4c8a-9d2f-53454e545258");
    /** Descritor padrão para ligar as notificações (CCCD). */
    public static final UUID CCCD = UUID.fromString("00002902-0000-1000-8000-00805f9b34fb");

    public static final int DEVICE_ID_LEN = 16;
    public static final int NONCE_LEN = 16;
    public static final int TAG_LEN = 32;
    public static final int CHALLENGE_WIRE_LEN = 20;
    public static final int PROOF_WIRE_LEN = 47;
    public static final int PROOF_MSG_LEN = 54;

    public static final class Challenge {
        public final long counter;          // uint32
        public final byte[] nonce;
        public Challenge(long counter, byte[] nonce) { this.counter = counter; this.nonce = nonce; }
    }

    /** Contexto assinado (coordenadas em graus × 1e7; velocidade em décimas de m/s). */
    public static final class Context {
        public boolean hasLocation;
        public int latE7, lonE7;
        public int accuracyM, speedDms;     // uint16
        public boolean moving;

        public static Context none() { return new Context(); }

        public static Context fromLocation(double lat, double lon, float accuracy, float speedMs, boolean hasSpeed) {
            Context c = new Context();
            c.hasLocation = true;
            c.latE7 = clampI32(Math.round(lat * 1e7));
            c.lonE7 = clampI32(Math.round(lon * 1e7));
            c.accuracyM = clampU16(accuracy);
            c.speedDms = hasSpeed ? clampU16(speedMs * 10.0) : 0;
            c.moving = c.speedDms >= 10;
            return c;
        }

        int flags() { return (hasLocation ? 1 : 0) | (moving ? 2 : 0); }
    }

    static int clampU16(double v) {
        if (Double.isNaN(v) || v <= 0) return 0;
        return (int) Math.min(0xffff, Math.round(v));
    }

    static int clampI32(long v) {
        return (int) Math.max(Integer.MIN_VALUE, Math.min(Integer.MAX_VALUE, v));
    }

    public static String advertisedName(String serial) {
        return "SentriX-" + (serial.length() > 4 ? serial.substring(serial.length() - 4) : serial);
    }

    public static Challenge decodeChallenge(byte[] b) {
        if (b == null || b.length != CHALLENGE_WIRE_LEN) throw new IllegalArgumentException("desafio inválido");
        ByteBuffer bb = ByteBuffer.wrap(b).order(ByteOrder.BIG_ENDIAN);
        long counter = bb.getInt() & 0xffffffffL;
        byte[] nonce = new byte[NONCE_LEN];
        bb.get(nonce);
        return new Challenge(counter, nonce);
    }

    /** Mensagem SXK2 de 54 bytes (o cofre calcula o HMAC sobre ela). kind = 'P' ou 'A'. */
    public static byte[] buildProofMessage(char kind, byte[] deviceId, Challenge c, Context ctx) {
        if (deviceId.length != DEVICE_ID_LEN || c.nonce.length != NONCE_LEN) throw new IllegalArgumentException("tamanho");
        ByteBuffer bb = ByteBuffer.allocate(PROOF_MSG_LEN).order(ByteOrder.BIG_ENDIAN);
        bb.put((byte) 'S').put((byte) 'X').put((byte) 'K').put((byte) '2');
        bb.put((byte) kind);
        bb.put(deviceId);
        bb.put(c.nonce);
        bb.putInt((int) c.counter);
        bb.put((byte) ctx.flags());
        bb.putInt(ctx.hasLocation ? ctx.latE7 : 0);
        bb.putInt(ctx.hasLocation ? ctx.lonE7 : 0);
        bb.putShort((short) (ctx.hasLocation ? ctx.accuracyM : 0));
        bb.putShort((short) ctx.speedDms);
        return bb.array();
    }

    /** Pacote de 47 bytes escrito na característica "prova". */
    public static byte[] encodeProof(int phoneId, char kind, Context ctx, byte[] tag) {
        if (phoneId < 1 || phoneId > 255 || tag.length != TAG_LEN) throw new IllegalArgumentException("prova inválida");
        ByteBuffer bb = ByteBuffer.allocate(PROOF_WIRE_LEN).order(ByteOrder.BIG_ENDIAN);
        bb.put((byte) phoneId);
        bb.put((byte) kind);
        bb.put((byte) ctx.flags());
        bb.putInt(ctx.hasLocation ? ctx.latE7 : 0);
        bb.putInt(ctx.hasLocation ? ctx.lonE7 : 0);
        bb.putShort((short) (ctx.hasLocation ? ctx.accuracyM : 0));
        bb.putShort((short) ctx.speedDms);
        bb.put(tag);
        return bb.array();
    }

    public static byte[] hexToBytes(String hex) {
        String h = hex.trim().toLowerCase(java.util.Locale.ROOT);
        if (h.length() % 2 != 0 || !h.matches("[0-9a-f]*")) throw new IllegalArgumentException("hex");
        byte[] out = new byte[h.length() / 2];
        for (int i = 0; i < out.length; i++) out[i] = (byte) Integer.parseInt(h.substring(2 * i, 2 * i + 2), 16);
        return out;
    }
}
