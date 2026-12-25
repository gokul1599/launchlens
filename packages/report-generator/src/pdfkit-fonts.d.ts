declare module "pdfkit" {
  export interface StandardFontData {
    readonly name: string;
    readonly bbox: readonly number[];
    readonly ascender: number;
    readonly descender: number;
    readonly xHeight: number;
    readonly capHeight: number;
    readonly glyphNames: Readonly<Record<string, unknown>>;
    readonly glyphWidths: Readonly<Record<string, number>>;
    readonly kernPairs: Readonly<Record<string, number>>;
  }

  export const PDFDocument: typeof import("pdfkit");
  export function registerStdFonts(...fontData: StandardFontData[]): void;
}

declare module "pdfkit/standard-fonts/Helvetica" {
  import type { StandardFontData } from "pdfkit";
  const Helvetica: StandardFontData;
  export default Helvetica;
}

declare module "pdfkit/standard-fonts/HelveticaBold" {
  import type { StandardFontData } from "pdfkit";
  const HelveticaBold: StandardFontData;
  export default HelveticaBold;
}
