/**
 * Triggers a clean browser file download from string content and revokes the temporary object URL.
 */
export function downloadTextFile(filename: string, content: string, mime = "text/plain;charset=utf-8"): void {
  const blob = new Blob([content], { type: mime });
  downloadBlobFile(filename, blob);
}

/**
 * Triggers a clean browser file download from a Blob and revokes its URL on a deferred tick.
 */
export function downloadBlobFile(filename: string, blob: Blob): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
