// SentriX — prepara a APK assinada para a página de download (https://app.<domínio>/download/).
//
// Uso (depois de "npm run build:android:release" e "gradlew assembleRelease"):
//   npm run publish:apk
//
// Confirma que a APK está assinada (apksigner) e é release (não debuggable), e copia-a para
// deploy/downloads/sentrix.apk, com o version.json que a página mostra: versão, tamanho, data, SHA-256 do
// ficheiro e impressão digital do certificado (para quem quiser confirmar que a APK é a original).
// Depois, copiar a pasta deploy/downloads para o servidor (ver deploy/README.md).
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const apk = join(root, "android/app/build/outputs/apk/release/app-release.apk");
const outDir = resolve(root, "../deploy/downloads");

function fail(message) {
  console.error(`PARADO: ${message}`);
  process.exit(1);
}

if (!existsSync(apk)) fail(`não existe ${apk}. Compile primeiro a versão release (ver deploy/README.md).`);

// Ferramentas do Android SDK (build-tools mais recente).
const sdk = process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT || "C:/Android/sdk";
const buildToolsDir = join(sdk, "build-tools");
if (!existsSync(buildToolsDir)) fail(`não encontro ${buildToolsDir} (defina ANDROID_HOME).`);
const latest = readdirSync(buildToolsDir).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).pop();
const tools = join(buildToolsDir, latest);
const win = process.platform === "win32";
const aapt2 = join(tools, win ? "aapt2.exe" : "aapt2");
const apksigner = join(tools, win ? "apksigner.bat" : "apksigner");

// No Windows o apksigner é um .bat: corre através do cmd.exe (sem juntar argumentos numa linha de comandos).
const run = (cmd, args) =>
  win && cmd.endsWith(".bat")
    ? execFileSync(process.env.ComSpec || "cmd.exe", ["/d", "/s", "/c", cmd, ...args], { encoding: "utf8" })
    : execFileSync(cmd, args, { encoding: "utf8" });

// 1. Assinatura válida e certificado.
let certs;
try {
  certs = run(apksigner, ["verify", "--print-certs", apk]);
} catch {
  fail("a APK não está assinada (falta android/keystore.properties?). Não se publica uma APK sem assinatura.");
}
const certSha256 = /certificate SHA-256 digest: ([0-9a-f]+)/i.exec(certs)?.[1];
if (!certSha256) fail("não consegui ler o certificado da APK.");
if (/CN=Android Debug/i.test(certs)) fail("a APK está assinada com a chave de debug. Use a chave release.");

// 2. Versão e confirmação de que não é debuggable.
const badging = run(aapt2, ["dump", "badging", apk]);
const pkg = /package: name='([^']+)' versionCode='(\d+)' versionName='([^']+)'/.exec(badging);
if (!pkg) fail("não consegui ler a versão da APK.");
if (pkg[1] !== "pt.sentrix.app") fail(`pacote inesperado: ${pkg[1]}`);
if (/application-debuggable/.test(badging)) fail("a APK é debuggable (versão debug). Publique só a release.");
const minSdk = /minSdkVersion:'(\d+)'/.exec(badging)?.[1] ?? null;

// 3. Copiar e descrever.
mkdirSync(outDir, { recursive: true });
const target = join(outDir, "sentrix.apk");
copyFileSync(apk, target);
const bytes = readFileSync(target);
const info = {
  app: "SentriX",
  package: pkg[1],
  versionName: pkg[3],
  versionCode: Number(pkg[2]),
  minSdk: minSdk ? Number(minSdk) : null,
  size: statSync(target).size,
  sha256: createHash("sha256").update(bytes).digest("hex"),
  certSha256: certSha256.toLowerCase(),
  publishedAt: new Date().toISOString(),
  file: "sentrix.apk",
};
writeFileSync(join(outDir, "version.json"), JSON.stringify(info, null, 2) + "\n");

console.log(`Pronto: SentriX ${info.versionName} (código ${info.versionCode}), ${(info.size / 1048576).toFixed(1)} MB`);
console.log(`  ${target}`);
console.log(`  SHA-256 do ficheiro: ${info.sha256}`);
console.log(`  Certificado (SHA-256): ${info.certSha256}`);
console.log("Próximo passo: copiar deploy/downloads para o servidor (deploy/README.md, secção da APK).");
