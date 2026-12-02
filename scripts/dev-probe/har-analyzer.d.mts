export interface NormalizedEntry {
  index: number;
  method: string;
  url: string;
  category: string;
  status: number;
  mimeType: string;
  requestHeaders: Array<{ name: string; value: string }>;
  responseHeaders: Array<{ name: string; value: string }>;
  requestBody: string;
  responseBody: string;
}

export interface NormalizedCapture {
  sourceType: string;
  sourcePath: string;
  entries: NormalizedEntry[];
}

export function classifyEntryUrl(rawUrl: string): string;
export function loadNormalizedCapture(inputPath: string): NormalizedCapture;
export function decodeExt525001261Header(
  rawValue: string,
  extFieldMap?: Record<string, number>,
): Record<string, unknown> | null;
export function analyzeStreamGenerateInnerReq(
  requestBody: string,
  streamFieldMap?: Record<string, number>,
): Record<string, unknown> | null;
export function detectCandStructuralAnomalies(
  cand: unknown,
  root?: unknown,
): Array<{ code: string; location: string; detail: string }>;
export function analyzeCaptureData(
  capture: NormalizedCapture,
  options?: {
    alwaysDumpSnippets?: boolean;
    writeSnippets?: boolean;
    snippetsDir?: string;
    timestampSlug?: string;
  },
): Record<string, unknown>;
export function analyzeCaptureAndWriteReport(
  inputPath: string,
  options?: {
    outPath?: string;
    alwaysDumpSnippets?: boolean;
    writeSnippets?: boolean;
    snippetsDir?: string;
    timestampSlug?: string;
  },
): {
  report: Record<string, unknown>;
  reportPath: string;
  snippetFiles: Array<{ category: string; path: string; snippetCount: number }>;
};
