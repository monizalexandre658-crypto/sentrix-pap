package pt.sentrix.app;

import static org.junit.Assert.assertArrayEquals;
import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertTrue;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Base64;

import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;

import org.junit.Test;

/**
 * O protocolo em Java tem de ser byte a byte igual ao da app (TypeScript) e ao do firmware.
 * Vetor de referência: o mesmo de frontend/tests/lib.test.ts, aceite pelo KeyVerifier do firmware (g++, 2026-11-24).
 */
public class PhoneKeyProtocolTest {
    private static final String SERIAL = "SX-3948C79741";
    private static final String DEVICE_ID = "3d7ea34f49690e741e649a5e82c0fb83";
    private static final String AUTH = "Is6z9Ge8zN270ZJNpfO03xNAlnPxSMCUGa3kBgcRyiU=";
    private static final String NONCE = "b29b8b76be80620ed68e43f6f33910ab";
    private static final String WIRE =
            "3d410117148dd8fa8d7418000c0000298451661c060971719c062849530cfd07f20782e8299faf6cc7cd090ad95265";

    private static String hex(byte[] b) {
        StringBuilder s = new StringBuilder();
        for (byte x : b) s.append(String.format("%02x", x & 0xff));
        return s.toString();
    }

    @Test
    public void deviceIdIsSha256OfSerial() throws Exception {
        byte[] d = MessageDigest.getInstance("SHA-256").digest(("SXK-DEVICE:" + SERIAL).getBytes(StandardCharsets.UTF_8));
        assertEquals(DEVICE_ID, hex(d).substring(0, 32));
    }

    @Test
    public void goldenAuthProofMatchesFirmwareVector() throws Exception {
        byte[] challengeWire = new byte[20];
        challengeWire[3] = 2;
        System.arraycopy(PhoneKeyProtocol.hexToBytes(NONCE), 0, challengeWire, 4, 16);
        PhoneKeyProtocol.Challenge c = PhoneKeyProtocol.decodeChallenge(challengeWire);
        assertEquals(2L, c.counter);

        PhoneKeyProtocol.Context ctx = PhoneKeyProtocol.Context.fromLocation(38.7223, -9.1393, 12f, 0f, true);
        byte[] msg = PhoneKeyProtocol.buildProofMessage('A', PhoneKeyProtocol.hexToBytes(DEVICE_ID), c, ctx);
        assertEquals(54, msg.length);

        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(Base64.getDecoder().decode(AUTH), "HmacSHA256"));
        byte[] wire = PhoneKeyProtocol.encodeProof(61, 'A', ctx, mac.doFinal(msg));
        assertEquals(WIRE, hex(wire));
    }

    @Test
    public void noLocationZeroesCoordinatesButSignsSpeed() {
        PhoneKeyProtocol.Context ctx = PhoneKeyProtocol.Context.none();
        ctx.latE7 = 999;
        ctx.speedDms = 5;
        PhoneKeyProtocol.Challenge c = new PhoneKeyProtocol.Challenge(7, new byte[16]);
        byte[] m = PhoneKeyProtocol.buildProofMessage('P', new byte[16], c, ctx);
        byte[] tail = new byte[13];
        System.arraycopy(m, 41, tail, 0, 13);
        assertArrayEquals(new byte[] {0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 5}, tail);
    }

    @Test
    public void counterAboveIntMaxAndNegativeCoordinates() {
        byte[] w = new byte[20];
        w[0] = (byte) 0xff; w[1] = (byte) 0xff; w[2] = (byte) 0xff; w[3] = (byte) 0xfe;
        assertEquals(0xfffffffeL, PhoneKeyProtocol.decodeChallenge(w).counter);
        PhoneKeyProtocol.Context ctx = PhoneKeyProtocol.Context.fromLocation(-0.0000001, 0, 1e9f, 2.04f, true);
        assertEquals(-1, ctx.latE7);
        assertEquals(0xffff, ctx.accuracyM);
        assertEquals(20, ctx.speedDms);
        assertTrue(ctx.moving);
        assertFalse(PhoneKeyProtocol.Context.fromLocation(1, 1, 5f, 0.5f, true).moving);
        assertEquals("SentriX-9741", PhoneKeyProtocol.advertisedName(SERIAL));
    }
}
