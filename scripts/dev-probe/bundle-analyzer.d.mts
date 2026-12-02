export interface BundleInput {
  url: string;
  text: string;
}

export interface BundleSnippet {
  anchor: string;
  bundleUrl: string;
  offset: number;
  length: number;
  text: string;
}

export function maskLongBlobsForRegex(jsText: string): string;
export function inspectProtocolSubfieldHits(
  safeJs: string,
  blKey?: string,
): {
  ext525001261: Record<string, boolean>;
  streamGenerateReq: Record<string, boolean>;
  userStatus: Record<string, boolean>;
};
export function extractBundleSnippets(
  bundles: BundleInput[],
  anchors: string[],
  options?: { beforeChars?: number; afterChars?: number; maxMatchesPerAnchor?: number },
): BundleSnippet[];
export function formatSnippetDocument(category: string, snippets: BundleSnippet[]): string;
export function analyzeBundles(
  bundles: BundleInput[],
  options?: {
    alwaysDumpSnippets?: boolean;
    writeSnippets?: boolean;
    snippetsDir?: string;
    timestampSlug?: string;
  },
): {
  bundleCount: number;
  bundles: Array<{
    url: string;
    sizeBytes: number;
    rpcCount: number;
    wizKeyCount: number;
    hasProtocolAnchors: boolean;
  }>;
  coverage: Record<string, unknown>;
  newlyDiscovered: {
    rpcids: Record<string, string>;
    featureModes: Record<string, number>;
    thinkingLevels: Record<string, number>;
    modeCategories: Record<string, number>;
  };
  missedCategories: string[];
  snippetFiles: Array<{ category: string; path: string; snippetCount: number }>;
};
export function loadBundlesFromTarget(
  target?: string,
): Promise<{ sourceType: string; source: string; bundles: BundleInput[] }>;
