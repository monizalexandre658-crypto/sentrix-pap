import { useEffect, useRef, useState } from "react";
import { parseClaimPayload, type ClaimPayload } from "../../lib/claimPayload";

interface DetectedBarcode {
  rawValue: string;
}

interface BarcodeDetectorLike {
  detect: (source: HTMLVideoElement) => Promise<DetectedBarcode[]>;
}

declare global {
  interface Window {
    BarcodeDetector?: new (options: { formats: string[] }) => BarcodeDetectorLike;
  }
}

const SCAN_INTERVAL_MS = 300;
const MAX_DECODE_WIDTH = 640;

// O leitor nativo é mais rápido; o jsQR cobre os navegadores que não o têm.
async function createDecoder(): Promise<(video: HTMLVideoElement) => Promise<string | null>> {
  if (window.BarcodeDetector) {
    const detector = new window.BarcodeDetector({ formats: ["qr_code"] });
    return async (video) => {
      const [code] = await detector.detect(video);
      return code?.rawValue ?? null;
    };
  }

  const { default: jsQR } = await import("jsqr");
  const canvas = document.createElement("canvas");
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("Canvas indisponível");

  return async (video) => {
    if (video.videoWidth === 0) return null;
    const scale = Math.min(1, MAX_DECODE_WIDTH / video.videoWidth);
    canvas.width = Math.round(video.videoWidth * scale);
    canvas.height = Math.round(video.videoHeight * scale);
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height);
    return jsQR(data, width, height)?.data ?? null;
  };
}

type ScannerProblem = "unsupported" | "insecure" | "denied" | "no-camera" | "failed" | "bad-code" | null;

const PROBLEM_MESSAGES: Record<Exclude<ScannerProblem, null>, string> = {
  unsupported: "Este navegador não consegue ler QR Codes. Escreva os dados da etiqueta nos campos abaixo.",
  insecure: "A câmara só funciona numa ligação segura (HTTPS). Escreva os dados da etiqueta nos campos abaixo.",
  denied: "O acesso à câmara foi recusado. Pode autorizá-lo no navegador ou escrever os dados da etiqueta.",
  "no-camera": "Não foi encontrada nenhuma câmara. Escreva os dados da etiqueta nos campos abaixo.",
  failed: "Não foi possível usar a câmara. Escreva os dados da etiqueta nos campos abaixo.",
  "bad-code": "Este QR Code não pertence a um dispositivo SentriX.",
};

interface QrScannerProps {
  onResult: (payload: ClaimPayload) => void;
  onCancel: () => void;
}

export default function QrScanner({ onResult, onCancel }: QrScannerProps) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [problem, setProblem] = useState<ScannerProblem>(null);
  const onResultRef = useRef(onResult);

  useEffect(() => {
    onResultRef.current = onResult;
  });

  useEffect(() => {
    let stream: MediaStream | null = null;
    let timer = 0;
    let stopped = false;

    async function start() {
      if (!window.isSecureContext) return setProblem("insecure");
      if (!navigator.mediaDevices?.getUserMedia) return setProblem("unsupported");

      let readCode: (video: HTMLVideoElement) => Promise<string | null>;
      try {
        readCode = await createDecoder();
      } catch {
        return setProblem("unsupported");
      }

      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
      } catch (err) {
        const name = err instanceof DOMException ? err.name : "";
        setProblem(
          name === "NotAllowedError" ? "denied" : name === "NotFoundError" ? "no-camera" : "failed",
        );
        return;
      }

      if (stopped) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }

      const video = videoRef.current;
      if (!video) return;
      video.srcObject = stream;
      await video.play().catch(() => undefined);

      const scan = async () => {
        if (stopped) return;
        try {
          const code = await readCode(video);
          if (code) {
            const payload = parseClaimPayload(code);
            if (payload) {
              onResultRef.current(payload);
              return;
            }
            setProblem("bad-code");
          }
        } catch {
          // Um frame pode falhar antes de o vídeo estar pronto; o seguinte volta a tentar.
        }
        timer = window.setTimeout(() => void scan(), SCAN_INTERVAL_MS);
      };
      void scan();
    }

    void start();

    return () => {
      stopped = true;
      window.clearTimeout(timer);
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, []);

  const blocking = problem !== null && problem !== "bad-code";

  return (
    <div className="cc-qr">
      {!blocking && <video ref={videoRef} className="cc-qr-video" muted playsInline aria-label="Pré-visualização da câmara" />}
      {problem && <p className="cc-field-warning" role="alert">{PROBLEM_MESSAGES[problem]}</p>}
      <button type="button" className="cc-button" onClick={onCancel}>
        {blocking ? "Fechar" : "Cancelar leitura"}
      </button>
    </div>
  );
}
