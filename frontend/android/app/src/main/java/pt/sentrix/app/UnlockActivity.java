package pt.sentrix.app;

import android.app.Activity;
import android.hardware.biometrics.BiometricManager;
import android.hardware.biometrics.BiometricPrompt;
import android.os.Build;
import android.os.Bundle;
import android.os.CancellationSignal;
import android.widget.Toast;

/**
 * Ecrã transparente aberto pela ação "Desbloquear" da notificação (e pelo botão da app com a chave em segundo
 * plano): pede a impressão digital, o rosto ou o código e, se o dono confirmar, o serviço envia a prova AUTH.
 * A chave AUTH fica utilizável durante 120 s depois desta confirmação (regra do cofre, não desta classe).
 */
public class UnlockActivity extends Activity {
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.R) {
            Toast.makeText(this, "É preciso Android 11 ou mais recente.", Toast.LENGTH_LONG).show();
            finish();
            return;
        }
        BiometricPrompt prompt = new BiometricPrompt.Builder(this)
                .setTitle("Chave do SentriX")
                .setSubtitle("Confirme que é o dono para ligar o carro")
                .setAllowedAuthenticators(BiometricManager.Authenticators.BIOMETRIC_STRONG
                        | BiometricManager.Authenticators.DEVICE_CREDENTIAL)
                .build();
        prompt.authenticate(new CancellationSignal(), getMainExecutor(), new BiometricPrompt.AuthenticationCallback() {
            @Override
            public void onAuthenticationSucceeded(BiometricPrompt.AuthenticationResult result) {
                PhoneKeyService.start(UnlockActivity.this, PhoneKeyService.ACTION_SEND_AUTH);
                Toast.makeText(UnlockActivity.this, "Prova de dono enviada ao SentriX.", Toast.LENGTH_SHORT).show();
                finish();
            }

            @Override
            public void onAuthenticationError(int code, CharSequence text) {
                finish();
            }
        });
    }
}
