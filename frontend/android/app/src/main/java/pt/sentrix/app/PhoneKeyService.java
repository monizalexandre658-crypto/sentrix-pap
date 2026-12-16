package pt.sentrix.app;

import android.Manifest;
import android.annotation.SuppressLint;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothGatt;
import android.bluetooth.BluetoothGattCallback;
import android.bluetooth.BluetoothGattCharacteristic;
import android.bluetooth.BluetoothGattDescriptor;
import android.bluetooth.BluetoothGattService;
import android.bluetooth.BluetoothManager;
import android.bluetooth.BluetoothProfile;
import android.bluetooth.le.BluetoothLeScanner;
import android.bluetooth.le.ScanCallback;
import android.bluetooth.le.ScanFilter;
import android.bluetooth.le.ScanResult;
import android.bluetooth.le.ScanSettings;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.location.Location;
import android.location.LocationManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.ParcelUuid;
import android.os.SystemClock;
import android.security.keystore.UserNotAuthenticatedException;
import android.util.Log;

import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;

import java.util.Collections;

/**
 * SentriX — chave do telemóvel em segundo plano (serviço em primeiro plano, com notificação permanente).
 *
 * Com a app fechada: procura o "SentriX-XXXX" do carro (procura de baixo consumo), liga-se, recebe cada desafio
 * novo (5 s) e responde com a prova PRESENCE (a chave de presença funciona com o telemóvel bloqueado). A prova AUTH
 * (dono) só sai depois da impressão digital ou do código: ação "Desbloquear" da notificação (UnlockActivity) ou o
 * botão da app. Se a ligação cair, volta a procurar. Os segredos nunca saem do cofre do Android.
 */
public class PhoneKeyService extends Service {
    private static final String TAG = "SentriXKey";
    static final String ACTION_START = "pt.sentrix.app.phonekey.START";
    static final String ACTION_STOP = "pt.sentrix.app.phonekey.STOP";
    static final String ACTION_SEND_AUTH = "pt.sentrix.app.phonekey.SEND_AUTH";
    static final String PREFS = "sentrix_phonekey_bg";
    private static final String CHANNEL = "sentrix_phonekey";
    private static final int NOTIFICATION_ID = 4107;
    private static final long CHALLENGE_TTL_MS = 5000;
    private static final long RESCAN_DELAY_MS = 3000;

    // Estado lido pelo plugin (a app mostra-o no ecrã "Chave").
    static volatile boolean running = false;
    static volatile String state = "idle";
    static volatile long lastPresenceAt = 0;
    static volatile long lastAuthAt = 0;
    static volatile String lastError = "";

    private final Handler handler = new Handler(Looper.getMainLooper());
    private String alias, serial, wantedName;
    private int keyIndex;
    private byte[] deviceId;
    private BluetoothLeScanner scanner;
    private BluetoothGatt gatt;
    private BluetoothGattCharacteristic proofChar;
    private PhoneKeyProtocol.Challenge challenge;
    private long challengeAt;           // relógio monotónico
    private boolean writing = false;
    private int authSendsLeft = 0;      // AUTH vai no desafio atual e no seguinte (o primeiro pode expirar)
    private boolean scanning = false;

    @Override
    public IBinder onBind(Intent intent) { return null; }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent == null ? ACTION_START : intent.getAction();
        if (ACTION_STOP.equals(action)) {
            getSharedPreferences(PREFS, MODE_PRIVATE).edit().putBoolean("enabled", false).apply();
            stopSelf();
            return START_NOT_STICKY;
        }
        if (!loadConfig()) {
            lastError = "Chave deste telemóvel não configurada.";
            stopSelf();
            return START_NOT_STICKY;
        }
        if (!running) {
            if (!goForeground()) {
                stopSelf();
                return START_NOT_STICKY;
            }
            running = true;
            startScan();
        }
        if (ACTION_SEND_AUTH.equals(action)) {
            authSendsLeft = 2;
            trySendAuth();
        }
        return START_STICKY;
    }

    private boolean loadConfig() {
        SharedPreferences p = getSharedPreferences(PREFS, MODE_PRIVATE);
        alias = p.getString("alias", null);
        serial = p.getString("serial", null);
        keyIndex = p.getInt("keyIndex", 0);
        String dev = p.getString("deviceIdHex", null);
        if (!PhoneKeyVault.validAlias(alias) || serial == null || keyIndex < 1 || dev == null) return false;
        try { deviceId = PhoneKeyProtocol.hexToBytes(dev); } catch (IllegalArgumentException e) { return false; }
        wantedName = PhoneKeyProtocol.advertisedName(serial);
        return deviceId.length == PhoneKeyProtocol.DEVICE_ID_LEN;
    }

    // ── Notificação ──
    private Notification buildNotification(String text) {
        NotificationManager nm = getSystemService(NotificationManager.class);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && nm.getNotificationChannel(CHANNEL) == null) {
            NotificationChannel ch = new NotificationChannel(CHANNEL, "Chave do telemóvel", NotificationManager.IMPORTANCE_LOW);
            ch.setDescription("Mantém o telemóvel a funcionar como chave do carro.");
            ch.setShowBadge(false);
            nm.createNotificationChannel(ch);
        }
        int immutable = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M ? PendingIntent.FLAG_IMMUTABLE : 0;
        PendingIntent open = PendingIntent.getActivity(this, 0,
                new Intent(this, MainActivity.class).setFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP), immutable);
        PendingIntent unlock = PendingIntent.getActivity(this, 1,
                new Intent(this, UnlockActivity.class).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK), immutable);
        PendingIntent stop = PendingIntent.getService(this, 2,
                new Intent(this, PhoneKeyService.class).setAction(ACTION_STOP), immutable);
        return new NotificationCompat.Builder(this, CHANNEL)
                .setSmallIcon(R.drawable.ic_stat_sentrix_key)
                .setContentTitle("SentriX — chave ativa")
                .setContentText(text)
                .setOngoing(true)
                .setOnlyAlertOnce(true)
                .setSilent(true)
                .setContentIntent(open)
                .addAction(0, "Desbloquear", unlock)
                .addAction(0, "Parar", stop)
                .setPriority(NotificationCompat.PRIORITY_LOW)
                .build();
    }

    private void updateNotification(String text) {
        if (!running) return;
        NotificationManager nm = getSystemService(NotificationManager.class);
        try { nm.notify(NOTIFICATION_ID, buildNotification(text)); } catch (SecurityException ignored) { /* sem permissão */ }
    }

    private boolean hasPermission(String p) {
        return ContextCompat.checkSelfPermission(this, p) == PackageManager.PERMISSION_GRANTED;
    }

    private boolean goForeground() {
        Notification n = buildNotification("À procura de " + wantedName + "…");
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                int types = ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE;
                if (hasPermission(Manifest.permission.ACCESS_FINE_LOCATION)) types |= ServiceInfo.FOREGROUND_SERVICE_TYPE_LOCATION;
                startForeground(NOTIFICATION_ID, n, types);
            } else {
                startForeground(NOTIFICATION_ID, n);
            }
            return true;
        } catch (RuntimeException e) {
            lastError = "O Android não deixou iniciar a chave em segundo plano: dê as permissões de Bluetooth.";
            Log.w(TAG, "startForeground recusado", e);
            return false;
        }
    }

    // ── Procura e ligação ──
    private boolean bluetoothAllowed() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.S) {
            return hasPermission(Manifest.permission.BLUETOOTH_SCAN) && hasPermission(Manifest.permission.BLUETOOTH_CONNECT);
        }
        return hasPermission(Manifest.permission.ACCESS_FINE_LOCATION);
    }

    @SuppressLint("MissingPermission")
    private void startScan() {
        if (!running || scanning || gatt != null) return;
        BluetoothManager bm = getSystemService(BluetoothManager.class);
        BluetoothAdapter adapter = bm == null ? null : bm.getAdapter();
        if (adapter == null || !adapter.isEnabled() || !bluetoothAllowed()) {
            setState("bluetooth_off", "Bluetooth desligado ou sem permissão.");
            handler.postDelayed(this::startScan, 15000);
            return;
        }
        scanner = adapter.getBluetoothLeScanner();
        if (scanner == null) { handler.postDelayed(this::startScan, 15000); return; }
        ScanFilter filter = new ScanFilter.Builder().setServiceUuid(new ParcelUuid(PhoneKeyProtocol.SERVICE)).build();
        ScanSettings settings = new ScanSettings.Builder().setScanMode(ScanSettings.SCAN_MODE_LOW_POWER).build();
        try {
            scanner.startScan(Collections.singletonList(filter), settings, scanCallback);
            scanning = true;
            setState("scanning", "À procura de " + wantedName + "…");
        } catch (SecurityException e) {
            setState("bluetooth_off", "Sem permissão de Bluetooth.");
        }
    }

    @SuppressLint("MissingPermission")
    private void stopScan() {
        if (!scanning || scanner == null) return;
        try { scanner.stopScan(scanCallback); } catch (RuntimeException ignored) { /* já parado */ }
        scanning = false;
    }

    private final ScanCallback scanCallback = new ScanCallback() {
        @SuppressLint("MissingPermission")
        @Override
        public void onScanResult(int callbackType, ScanResult result) {
            String name = result.getScanRecord() != null ? result.getScanRecord().getDeviceName() : null;
            if (name == null) {
                try { name = result.getDevice().getName(); } catch (SecurityException ignored) { /* sem nome */ }
            }
            if (!wantedName.equals(name) || gatt != null) return;
            stopScan();
            connect(result.getDevice());
        }

        @Override
        public void onScanFailed(int errorCode) {
            scanning = false;
            setState("scanning", "Nova procura em breve…");
            handler.postDelayed(PhoneKeyService.this::startScan, RESCAN_DELAY_MS * 5);
        }
    };

    @SuppressLint("MissingPermission")
    private void connect(BluetoothDevice device) {
        setState("connecting", "A ligar a " + wantedName + "…");
        try {
            gatt = Build.VERSION.SDK_INT >= Build.VERSION_CODES.M
                    ? device.connectGatt(this, false, gattCallback, BluetoothDevice.TRANSPORT_LE)
                    : device.connectGatt(this, false, gattCallback);
        } catch (SecurityException e) {
            gatt = null;
            handler.postDelayed(this::startScan, RESCAN_DELAY_MS);
        }
    }

    @SuppressLint("MissingPermission")
    private void dropConnection() {
        BluetoothGatt g = gatt;
        gatt = null;
        proofChar = null;
        challenge = null;
        writing = false;
        if (g != null) {
            try { g.disconnect(); g.close(); } catch (SecurityException ignored) { /* fechado */ }
        }
    }

    private final BluetoothGattCallback gattCallback = new BluetoothGattCallback() {
        @SuppressLint("MissingPermission")
        @Override
        public void onConnectionStateChange(BluetoothGatt g, int status, int newState) {
            handler.post(() -> {
                if (newState == BluetoothProfile.STATE_CONNECTED && status == BluetoothGatt.GATT_SUCCESS) {
                    try { g.discoverServices(); } catch (SecurityException e) { dropConnection(); }
                } else {
                    dropConnection();
                    if (running) {
                        setState("scanning", "Longe do carro — à procura de " + wantedName + "…");
                        handler.postDelayed(PhoneKeyService.this::startScan, RESCAN_DELAY_MS);
                    }
                }
            });
        }

        @SuppressLint("MissingPermission")
        @Override
        public void onServicesDiscovered(BluetoothGatt g, int status) {
            handler.post(() -> {
                BluetoothGattService svc = g.getService(PhoneKeyProtocol.SERVICE);
                BluetoothGattCharacteristic ch = svc == null ? null : svc.getCharacteristic(PhoneKeyProtocol.CHALLENGE);
                proofChar = svc == null ? null : svc.getCharacteristic(PhoneKeyProtocol.PROOF);
                if (ch == null || proofChar == null) { dropConnection(); handler.postDelayed(PhoneKeyService.this::startScan, RESCAN_DELAY_MS); return; }
                try {
                    g.setCharacteristicNotification(ch, true);
                    BluetoothGattDescriptor cccd = ch.getDescriptor(PhoneKeyProtocol.CCCD);
                    if (cccd != null) {
                        writing = true;
                        if (Build.VERSION.SDK_INT >= 33) {
                            g.writeDescriptor(cccd, BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE);
                        } else {
                            cccd.setValue(BluetoothGattDescriptor.ENABLE_NOTIFICATION_VALUE);
                            g.writeDescriptor(cccd);
                        }
                    } else {
                        g.readCharacteristic(ch);
                    }
                } catch (SecurityException e) { dropConnection(); }
            });
        }

        @SuppressLint("MissingPermission")
        @Override
        public void onDescriptorWrite(BluetoothGatt g, BluetoothGattDescriptor d, int status) {
            handler.post(() -> {
                writing = false;
                setState("connected", "Perto do carro — presença ativa");
                // O valor atual pode ter até 5 s: serve para já; o próximo chega por notificação.
                BluetoothGattService svc = g.getService(PhoneKeyProtocol.SERVICE);
                if (svc != null) {
                    try { g.readCharacteristic(svc.getCharacteristic(PhoneKeyProtocol.CHALLENGE)); } catch (SecurityException ignored) { /* ignora */ }
                }
            });
        }

        @Override
        public void onCharacteristicRead(BluetoothGatt g, BluetoothGattCharacteristic c, byte[] value, int status) {
            if (status == BluetoothGatt.GATT_SUCCESS) handler.post(() -> onChallenge(value, false));
        }

        @SuppressWarnings("deprecation")
        @Override
        public void onCharacteristicRead(BluetoothGatt g, BluetoothGattCharacteristic c, int status) {
            if (Build.VERSION.SDK_INT < 33 && status == BluetoothGatt.GATT_SUCCESS) {
                final byte[] v = c.getValue();
                handler.post(() -> onChallenge(v, false));
            }
        }

        @Override
        public void onCharacteristicChanged(BluetoothGatt g, BluetoothGattCharacteristic c, byte[] value) {
            handler.post(() -> onChallenge(value, true));
        }

        @SuppressWarnings("deprecation")
        @Override
        public void onCharacteristicChanged(BluetoothGatt g, BluetoothGattCharacteristic c) {
            if (Build.VERSION.SDK_INT < 33) {
                final byte[] v = c.getValue();
                handler.post(() -> onChallenge(v, true));
            }
        }

        @Override
        public void onCharacteristicWrite(BluetoothGatt g, BluetoothGattCharacteristic c, int status) {
            handler.post(() -> { writing = false; drainPending(); });
        }
    };

    // ── Desafios e provas ──
    private char pendingKind = 0;

    private void onChallenge(byte[] value, boolean fresh) {
        try {
            challenge = PhoneKeyProtocol.decodeChallenge(value);
            // Sem notificação não se sabe a idade: conta como já com 4 s.
            challengeAt = SystemClock.elapsedRealtime() - (fresh ? 0 : 4000);
        } catch (IllegalArgumentException e) {
            return;
        }
        if (authSendsLeft > 0) trySendAuth();
        else send('P');
    }

    private void trySendAuth() {
        if (challenge == null || proofChar == null) return;   // envia no próximo desafio
        send('A');
    }

    private void drainPending() {
        if (pendingKind != 0) {
            char k = pendingKind;
            pendingKind = 0;
            send(k);
        }
    }

    @SuppressLint("MissingPermission")
    private void send(char kind) {
        BluetoothGatt g = gatt;
        if (g == null || proofChar == null || challenge == null) return;
        if (SystemClock.elapsedRealtime() - challengeAt > CHALLENGE_TTL_MS) return;  // expirado: espera o próximo
        if (writing) { if (kind == 'A' || pendingKind == 0) pendingKind = kind; return; }
        PhoneKeyProtocol.Context ctx = currentContext();
        byte[] msg = PhoneKeyProtocol.buildProofMessage(kind, deviceId, challenge, ctx);
        byte[] tag;
        try {
            tag = PhoneKeyVault.hmac(alias, String.valueOf(kind), msg);
        } catch (UserNotAuthenticatedException e) {
            // Fora da janela de 2 min: é preciso a impressão digital (ação "Desbloquear").
            authSendsLeft = 0;
            lastError = "Confirme a identidade (Desbloquear) para enviar a prova de dono.";
            return;
        } catch (Exception e) {
            lastError = kind == 'A' ? "Desbloqueie o telemóvel para enviar a prova de dono." : "O cofre não conseguiu assinar.";
            if (kind == 'A') authSendsLeft = 0;
            Log.w(TAG, "assinatura falhou: " + e.getClass().getSimpleName());
            return;
        }
        byte[] packet = PhoneKeyProtocol.encodeProof(keyIndex, kind, ctx, tag);
        try {
            boolean ok;
            if (Build.VERSION.SDK_INT >= 33) {
                ok = g.writeCharacteristic(proofChar, packet, BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT)
                        == android.bluetooth.BluetoothStatusCodes.SUCCESS;
            } else {
                proofChar.setWriteType(BluetoothGattCharacteristic.WRITE_TYPE_DEFAULT);
                proofChar.setValue(packet);
                ok = g.writeCharacteristic(proofChar);
            }
            if (!ok) return;
            writing = true;
            long now = System.currentTimeMillis();
            if (kind == 'A') {
                lastAuthAt = now;
                authSendsLeft = Math.max(0, authSendsLeft - 1);
                lastError = "";
            } else {
                lastPresenceAt = now;
            }
        } catch (SecurityException e) {
            lastError = "Sem permissão de Bluetooth.";
        }
    }

    /** Última posição conhecida (sem gastar bateria a pedir uma nova). Sem permissão: prova sem posição. */
    @SuppressLint("MissingPermission")
    private PhoneKeyProtocol.Context currentContext() {
        if (!hasPermission(Manifest.permission.ACCESS_FINE_LOCATION)) return PhoneKeyProtocol.Context.none();
        LocationManager lm = getSystemService(LocationManager.class);
        if (lm == null) return PhoneKeyProtocol.Context.none();
        Location best = null;
        for (String provider : new String[] {LocationManager.GPS_PROVIDER, LocationManager.NETWORK_PROVIDER, LocationManager.PASSIVE_PROVIDER}) {
            try {
                Location l = lm.getLastKnownLocation(provider);
                if (l != null && (best == null || l.getTime() > best.getTime())) best = l;
            } catch (RuntimeException ignored) { /* fornecedor indisponível */ }
        }
        if (best == null || System.currentTimeMillis() - best.getTime() > 120_000) return PhoneKeyProtocol.Context.none();
        return PhoneKeyProtocol.Context.fromLocation(best.getLatitude(), best.getLongitude(),
                best.hasAccuracy() ? best.getAccuracy() : 0f, best.hasSpeed() ? best.getSpeed() : 0f, best.hasSpeed());
    }

    private void setState(String s, String text) {
        state = s;
        updateNotification(text);
    }

    @Override
    public void onDestroy() {
        running = false;
        state = "idle";
        handler.removeCallbacksAndMessages(null);
        stopScan();
        dropConnection();
        super.onDestroy();
    }

    static void start(Context ctx, String action) {
        Intent i = new Intent(ctx, PhoneKeyService.class).setAction(action);
        ContextCompat.startForegroundService(ctx, i);
    }
}
