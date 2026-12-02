export interface CloneProfileResult {
  cloned: boolean;
  createdEmpty: boolean;
  sourceDir: string | null;
  destDir: string;
  copiedFiles: number;
  skippedEntries: number;
}

export interface UiControlNode {
  tag: string;
  role?: string;
  testId?: string;
  ariaLabel?: string;
  placeholder?: string;
  text?: string;
  disabled?: boolean;
  selected?: boolean;
  rect?: { x: number; y: number; width: number; height: number };
}

export interface UiTree {
  capturedAt?: string;
  url?: string;
  title?: string;
  readyState?: string;
  modeSelectors?: UiControlNode[];
  thinkingControls?: UiControlNode[];
  toolItems?: UiControlNode[];
  inputControls?: UiControlNode[];
}

export function cloneBrowserProfile(
  srcDir: string | undefined,
  destDir: string,
  options?: { clean?: boolean },
): CloneProfileResult;

export function shouldCaptureResponseBody(url: string, mimeType?: string): boolean;

export function diffUiTrees(
  prevTree: UiTree,
  nextTree: UiTree,
): {
  summary: {
    totalAdded: number;
    totalRemoved: number;
    totalChanged: number;
    hasChanges: boolean;
  };
  categories: Record<
    string,
    {
      added: UiControlNode[];
      removed: UiControlNode[];
      changed: Array<{ key: string; item: UiControlNode; diffs: Record<string, unknown> }>;
      unchangedCount: number;
    }
  >;
};

export function buildDomInspectExpression(): string;
