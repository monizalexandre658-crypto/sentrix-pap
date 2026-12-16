package pt.sentrix.app;

import android.app.KeyguardManager;
import android.Manifest;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.hardware.biometrics.BiometricManager;
import android.hardware.biometrics.BiometricPrompt;
import android.os.Build;
import android.os.CancellationSignal;
import android.security.keystore.KeyPermanentlyInvalidatedException;
import android.security.keystore.KeyProperties;
import android.security.keystore.KeyProtection;
import android.security.keystore.UserNotAuthenticatedException;
import android.util.Base64;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.PermissionState;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;

import java.security.KeyStore;
import java.util.Arrays;
import java.util.concurrent.Executor;

import javax.crypto.Mac;
import javax.crypto.SecretKey;
import javax.crypto.spec.SecretKeySpec;

/**
 * SentriX — cofre da chave do telemóvel (Android Keystore).
 *
 * Os dois segredos que o servidor entrega uma única vez no registo são importados para o Keystore e o JavaScript
 * deixa de os ter: a app só pede "assina esta mensagem" e recebe a etiqueta HMAC-SHA256.
 *   PRESENCE ("&lt;alias&gt;.P")  sem exigências: prova só que o telemóvel do dono está perto (funciona bloqueado).
 *   AUTH     ("&lt;alias&gt;.A")  só com o telemóvel desbloqueado (setUnlockedDeviceRequired) e até 120 s depois de o dono
 *                       se autenticar (impressão digital, rosto ou código). Um telemóvel roubado e bloqueado não
 *                       consegue assinar com ela.
 * Só Android 11 (API 30) ou mais recente: é a partir daí que a autenticação por tempo aceita biometria e código.
 */
@CapacitorPlugin(
        name = "PhoneKeyVault",
        permissions = { @Permission(alias = "notifications", strings = { Manifest.permission.POST_NOTIFICATIONS }) })
public class PhoneKeyPlugin extends Plugin {

    private static final String KEYSTORE = "AndroidKeyStore";
    private static final String ALGORITHM = "HmacSHA256";
    private static final int AUTH_WINDOW_SECONDS = 120;
    private static final int SECRET_LEN = 32;

    private static String aliasOf(String base, String kind) {
        return "sentrix.phonekey." + base + "." + kind;
    }

    private static boolean validAlias(String alias) {
        return alias != null && alias.matches("[A-Za-z0-9_-]{1,64}");
    }

    private KeyStore keyStore() throws Exception {
        KeyStore ks = KeyStore.getInstance(KEYSTORE);
        ks.load(null);
        return ks;
    }

    private boolean deviceSecure() {
        KeyguardManager km = (KeyguardManager) getContext().getSystemService(Context.KEYGUARD_SERVICE);
        return km != null && km.isDeviceSecure();
    }

    @PluginMethod
    public void status(PluginCall call) {
        JSObject r = new JSObject();
        boolean supported = Build.VERSION.SDK_INT >= Build.VERSION_CODES.R;
        r.put("supported", supported);
        r.put("sdk", Build.VERSION.SDK_INT);
        r.put("secureLockScreen", deviceSecure());
        boolean biometric = false;
        if (supported) {
            BiometricManager bm = getContext().getSystemService(BiometricManager.class);
            biometric = bm != null && bm.canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_STRONG) == BiometricManager.BIOMETRIC_SUCCESS;
        }
        r.put("biometric", biometric);
        call.resolve(r);
    }

    @PluginMethod
    public void hasKeys(PluginCall call) {
        String alias = call.getString("alias");
        if (!validAlias(alias)) { call.reject("Identificador inválido.", "BAD_INPUT"); return; }
        try {
            KeyStore ks = keyStore();
            JSObject r = new JSObject();
            r.put("presence", ks.containsAlias(aliasOf(alias, "P")));
            r.put("auth", ks.containsAlias(aliasOf(alias, "A")));
            call.resolve(r);
        } catch (Exception e) {
            call.reject("Não foi possível ler o cofre do telemóvel.", "KEYSTORE", e);
        }
    }

    @PluginMethod
    public void importKeys(PluginCall call) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) { call.reject("É preciso Android 11 ou mais recente.", "UNSUPPORTED"); return; }
        if (!deviceSecure()) { call.reject("Defina um bloqueio de ecrã (PIN, padrão ou palavra-passe) antes de registar a chave.", "NO_LOCK_SCREEN"); return; }
        String alias = call.getString("alias");
        if (!validAlias(alias)) { call.reject("Identificador inválido.", "BAD_INPUT"); return; }
        byte[] presence = null, auth = null;
        try {
            presence = Base64.decode(call.getString("presenceSecret", ""), Base64.NO_WRAP);
            auth = Base64.decode(call.getString("authSecret", ""), Base64.NO_WRAP);
            if (presence.length != SECRET_LEN || auth.length != SECRET_LEN) { call.reject("Segredos com tamanho errado.", "BAD_INPUT"); return; }
            KeyStore ks = keyStore();
            ks.setEntry(aliasOf(alias, "P"), new KeyStore.SecretKeyEntry(new SecretKeySpec(presence, ALGORITHM)),
                    new KeyProtection.Builder(KeyProperties.PURPOSE_SIGN).build());
            ks.setEntry(aliasOf(alias, "A"), new KeyStore.SecretKeyEntry(new SecretKeySpec(auth, ALGORITHM)),
                    new KeyProtection.Builder(KeyProperties.PURPOSE_SIGN)
                            .setUserAuthenticationRequired(true)
                            .setUserAuthenticationParameters(AUTH_WINDOW_SECONDS,
                                    KeyProperties.AUTH_BIOMETRIC_STRONG | KeyProperties.AUTH_DEVICE_CREDENTIAL)
                            .setUnlockedDeviceRequired(true)
                            .build());
            call.resolve();
        } catch (IllegalArgumentException e) {
            call.reject("Segredos inválidos.", "BAD_INPUT");
        } catch (Exception e) {
            deleteQuietly(alias);
            call.reject("O cofre do telemóvel recusou a chave.", "KEYSTORE", e);
        } finally {
            if (presence != null) Arrays.fill(presence, (byte) 0);
            if (auth != null) Arrays.fill(auth, (byte) 0);
        }
    }

    @PluginMethod
    public void deleteKeys(PluginCall call) {
        String alias = call.getString("alias");
        if (!validAlias(alias)) { call.reject("Identificador inválido.", "BAD_INPUT"); return; }
        deleteQuietly(alias);
        call.resolve();
    }

    private void deleteQuietly(String alias) {
        try {
            KeyStore ks = keyStore();
            ks.deleteEntry(aliasOf(alias, "P"));
            ks.deleteEntry(aliasOf(alias, "A"));
        } catch (Exception ignored) {
            // nada a apagar
        }
    }

    /** Assina com a chave PRESENCE ("P") ou AUTH ("A"). Na AUTH pede a impressão digital / código se for preciso. */
    @PluginMethod
    public void sign(PluginCall call) {
        String alias = call.getString("alias");
        String kind = call.getString("kind", "");
        if (!validAlias(alias) || !("P".equals(kind) || "A".equals(kind))) { call.reject("Pedido inválido.", "BAD_INPUT"); return; }
        final byte[] message;
        try {
            message = Base64.decode(call.getString("message", ""), Base64.NO_WRAP);
        } catch (IllegalArgumentException e) {
            call.reject("Mensagem inválida.", "BAD_INPUT");
            return;
        }
        if (message.length != 54) { call.reject("Mensagem com tamanho errado.", "BAD_INPUT"); return; }
        try {
            call.resolve(tag(alias, kind, message));
        } catch (UserNotAuthenticatedException e) {
            if (!call.getBoolean("prompt", true)) { call.reject("É preciso confirmar a identidade.", "AUTH_REQUIRED"); return; }
            promptThenSign(call, alias, kind, message);
        } catch (KeyPermanentlyInvalidatedException e) {
            call.reject("A chave deixou de ser válida (o bloqueio do ecrã mudou). Registe o telemóvel de novo.", "INVALIDATED");
        } catch (Exception e) {
            String msg = e.getMessage() == null ? "" : e.getMessage();
            if (msg.contains("Key user not authenticated") || msg.toLowerCase(java.util.Locale.ROOT).contains("locked")) {
                call.reject("Desbloqueie o telemóvel para usar a chave.", "LOCKED");
            } else {
                call.reject("O cofre não conseguiu assinar.", "KEYSTORE", e);
            }
        }
    }

    private JSObject tag(String alias, String kind, byte[] message) throws Exception {
        byte[] out = PhoneKeyVault.hmac(alias, kind, message);
        JSObject r = new JSObject();
        r.put("tag", Base64.encodeToString(out, Base64.NO_WRAP));
        return r;
    }

    private void promptThenSign(PluginCall call, String alias, String kind, byte[] message) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) { call.reject("É preciso Android 11 ou mais recente.", "UNSUPPORTED"); return; }
        getActivity().runOnUiThread(() -> {
            Executor executor = getContext().getMainExecutor();
            BiometricPrompt prompt = new BiometricPrompt.Builder(getContext())
                    .setTitle("Chave do SentriX")
                    .setSubtitle(call.getString("reason", "Confirme que é o dono para ligar o carro"))
                    .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG
                            | BiometricManager.Authenticators.DEVICE_CREDENTIAL)
                    .build();
            prompt.authenticate(new CancellationSignal(), executor, new BiometricPrompt.AuthenticationCallback() {
                @Override
                public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) {
                    try {
                        call.resolve(tag(alias, kind, message));
                    } catch (Exception e) {
                        call.reject("O cofre não conseguiu assinar.", "KEYSTORE", e);
                    }
                }

                @Override
                public void onAuthenticationError(int code, CharSequence text) {
                    call.reject(text == null ? "Autenticação cancelada." : text.toString(), "AUTH_CANCELLED");
                }
            });
        });
    }

    // ── Chave em segundo plano (PhoneKeyService) ──

    /** Liga o serviço com a chave deste telemóvel. Pede primeiro a permissão de notificações (Android 13+). */
    @PluginMethod
    public void startBackground(PluginCall call) {
        String alias = call.getString("alias");
        Integer keyIndex = call.getInt("keyIndex");
        String deviceIdHex = call.getString("deviceIdHex");
        String serial = call.getString("serial");
        if (!PhoneKeyVault.validAlias(alias) || keyIndex == null || keyIndex < 1 || keyIndex > 255
                || deviceIdHex == null || !deviceIdHex.matches("[0-9a-fA-F]{32}") || serial == null || serial.isEmpty()) {
            call.reject("Pedido inválido.", "BAD_INPUT");
            return;
        }
        getContext().getSharedPreferences(PhoneKeyService.PREFS, Context.MODE_PRIVATE).edit()
                .putString("alias", alias).putInt("keyIndex", keyIndex).putString("deviceIdHex", deviceIdHex.toLowerCase(java.util.Locale.ROOT))
                .putString("serial", serial).putBoolean("enabled", true).apply();
        if (Build.VERSION.SDK_INT >= 33 && getPermissionState("notifications") != PermissionState.GRANTED) {
            requestPermissionForAlias("notifications", call, "afterNotificationPermission");
            return;
        }
        launchService(call);
    }

    @PermissionCallback
    private void afterNotificationPermission(PluginCall call) {
        // Sem notificações o serviço funciona na mesma; só não se vê a notificação (o Android pode mostrá-la no gestor de tarefas).
        launchService(call);
    }

    private void launchService(PluginCall call) {
        try {
            PhoneKeyService.lastError = "";
            PhoneKeyService.start(getContext(), PhoneKeyService.ACTION_START);
            call.resolve();
        } catch (RuntimeException e) {
            call.reject("O Android não deixou iniciar a chave em segundo plano.", "FGS_DENIED", e);
        }
    }

    @PluginMethod
    public void stopBackground(PluginCall call) {
        Context ctx = getContext();
        ctx.getSharedPreferences(PhoneKeyService.PREFS, Context.MODE_PRIVATE).edit().putBoolean("enabled", false).apply();
        ctx.stopService(new Intent(ctx, PhoneKeyService.class));
        call.resolve();
    }

    @PluginMethod
    public void backgroundStatus(PluginCall call) {
        SharedPreferences p = getContext().getSharedPreferences(PhoneKeyService.PREFS, Context.MODE_PRIVATE);
        JSObject r = new JSObject();
        r.put("running", PhoneKeyService.running);
        r.put("enabled", p.getBoolean("enabled", false));
        r.put("alias", p.getString("alias", null));
        r.put("state", PhoneKeyService.state);
        r.put("lastPresenceAt", PhoneKeyService.lastPresenceAt);
        r.put("lastAuthAt", PhoneKeyService.lastAuthAt);
        r.put("lastError", PhoneKeyService.lastError);
        call.resolve(r);
    }

    /** Pede a impressão digital (ecrã transparente) e o serviço envia a prova de dono. */
    @PluginMethod
    public void backgroundUnlock(PluginCall call) {
        if (!PhoneKeyService.running) { call.reject("A chave em segundo plano não está ligada.", "NOT_RUNNING"); return; }
        getActivity().startActivity(new Intent(getContext(), UnlockActivity.class));
        call.resolve();
    }
}
