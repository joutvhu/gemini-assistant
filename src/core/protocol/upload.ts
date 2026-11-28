import fs from "node:fs";
import path from "node:path";
import { BrowserHttpClient } from "../transport/http-client.js";
import { AuthRequiredError, WizBootstrapData } from "./wiz-bootstrap.js";

export interface UploadedAttachment {
  uploadRef: string;
  filename: string;
  mimeType: string;
  size: number;
}

const MIME_BY_EXT: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".bmp": "image/bmp",
  ".pdf": "application/pdf",
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".csv": "text/csv",
  ".tsv": "text/tab-separated-values",
  ".json": "application/json",
  ".xml": "application/xml",
  ".html": "text/html",
  ".htm": "text/html",
  ".css": "text/css",
  ".js": "text/javascript",
  ".mjs": "text/javascript",
  ".ts": "text/typescript",
  ".tsx": "text/typescript",
  ".jsx": "text/javascript",
  ".py": "text/x-python",
  ".java": "text/x-java-source",
  ".go": "text/x-go",
  ".rs": "text/rust",
  ".c": "text/x-c",
  ".cpp": "text/x-c++",
  ".h": "text/x-c",
  ".yaml": "text/yaml",
  ".yml": "text/yaml",
  ".sql": "application/sql",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".docx":
    "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".xlsx":
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  ".pptx":
    "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

export function inferMimeType(filename: string): string {
  const ext = path.extname(filename).toLowerCase();
  return MIME_BY_EXT[ext] ?? "application/octet-stream";
}

export async function uploadLocalFile(
  http: BrowserHttpClient,
  wiz: WizBootstrapData,
  filePath: string,
): Promise<UploadedAttachment> {
  const resolved = path.resolve(filePath);
  if (!fs.existsSync(resolved)) {
    throw new Error(`File not found: ${resolved}`);
  }
  const stat = fs.statSync(resolved);
  if (!stat.isFile()) {
    throw new Error(`Path is not a regular file: ${resolved}`);
  }
  if (stat.size === 0) {
    throw new Error(`Cannot upload empty file: ${resolved}`);
  }

  const filename = path.basename(resolved);
  const mimeType = inferMimeType(filename);
  const bytes = fs.readFileSync(resolved);

  const baseHeaders: Record<string, string> = {
    "X-Tenant-Id": "bard-storage",
    ...(wiz.pushId ? { "Push-ID": wiz.pushId } : {}),
    ...(wiz.clientPctx ? { "X-Client-Pctx": wiz.clientPctx } : {}),
  };

  // Step 1: Scotty resumable start
  const startRes = await http.request(wiz.uploadUrl, {
    method: "POST",
    headers: {
      ...baseHeaders,
      "content-type": "text/plain;charset=UTF-8",
      "X-Goog-Upload-Protocol": "resumable",
      "X-Goog-Upload-Command": "start",
      "X-Goog-Upload-Header-Content-Length": String(bytes.length),
      "X-Goog-Upload-Header-Content-Type": mimeType,
    },
    body: `File name: ${filename}`,
    timeoutMs: 30_000,
  });

  if (startRes.status === 401 || startRes.status === 403) {
    throw new AuthRequiredError(
      `File upload start rejected with HTTP ${startRes.status}. Re-authenticate with \`gemini-assistant auth login\`.`,
    );
  }
  if (!startRes.ok) {
    const errText = await startRes.text();
    throw new Error(
      `File upload start failed (HTTP ${startRes.status}): ${errText.slice(0, 250)}`,
    );
  }

  const sessionUploadUrl = startRes.headers.get("x-goog-upload-url");
  if (!sessionUploadUrl) {
    throw new Error("File upload start response missing X-Goog-Upload-URL.");
  }

  // Step 2: Upload & finalize
  const uploadRes = await http.request(sessionUploadUrl, {
    method: "POST",
    headers: {
      ...baseHeaders,
      "content-type": mimeType,
      "X-Goog-Upload-Command": "upload, finalize",
      "X-Goog-Upload-Offset": "0",
    },
    body: new Uint8Array(bytes),
    timeoutMs: 120_000,
  });

  if (!uploadRes.ok) {
    const errText = await uploadRes.text();
    throw new Error(
      `File upload finalize failed (HTTP ${uploadRes.status}): ${errText.slice(0, 250)}`,
    );
  }

  const uploadRef = (await uploadRes.text()).trim();
  if (!uploadRef) {
    throw new Error("File upload finalize returned an empty upload reference.");
  }

  return {
    uploadRef,
    filename,
    mimeType,
    size: bytes.length,
  };
}
