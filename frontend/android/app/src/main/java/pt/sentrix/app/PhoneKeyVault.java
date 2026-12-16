package pt.sentrix.app;

import java.security.KeyStore;

import javax.crypto.Mac;
import javax.crypto.SecretKey;

/** Assinatura HMAC-SHA256 com as chaves do cofre (usada pelo plugin e pelo serviço em segundo plano). */
public final class PhoneKeyVault {
    private PhoneKeyVault() {}

    static final String KEYSTORE = "AndroidKeyStore";
    static final String ALGORITHM = "HmacSHA256";

    static String aliasOf(String base, String kind) {
        return "sentrix.phonekey." + base + "." + kind;
    }

    static boolean validAlias(String alias) {
        return alias != null && alias.matches("[A-Za-z0-9_-]{1,64}");
    }

    static KeyStore keyStore() throws Exception {
        KeyStore ks = KeyStore.getInstance(KEYSTORE);
        ks.load(null);
        return ks;
    }

    /**
     * kind "P" (presença, funciona bloqueado) ou "A" (dono; lança UserNotAuthenticatedException fora da janela de 120 s).
     * A chave nunca sai do cofre: só a etiqueta.
     */
    static byte[] hmac(String alias, String kind, byte[] message) throws Exception {
        SecretKey key = (SecretKey) keyStore().getKey(aliasOf(alias, kind), null);
        if (key == null) throw new IllegalStateException("NO_KEY");
        Mac mac = Mac.getInstance(ALGORITHM);
        mac.init(key);
        return mac.doFinal(message);
    }
}
