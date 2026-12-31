import { encodeQr, qrPath } from '@/lib/mfa/qr';

/** The otpauth URI as a QR, drawn here from the matrix: the secret never goes to an outside service. */
export function QrCode({ text }: { text: string }) {
  let drawing: ReturnType<typeof qrPath>;
  try {
    drawing = qrPath(encodeQr(text));
  } catch {
    return null; // Too long for the encoder: the key shown next to it works the same.
  }
  return (
    <svg role="img" aria-label="Código QR para tu aplicación de autenticación" viewBox={`0 0 ${drawing.size} ${drawing.size}`}
      shapeRendering="crispEdges" className="h-48 w-48 shrink-0 rounded-lg border border-slate-200">
      <rect width={drawing.size} height={drawing.size} fill="#fff" />
      <path d={drawing.path} fill="#000" />
    </svg>
  );
}
