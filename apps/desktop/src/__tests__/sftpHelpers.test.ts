import { describe, expect, it } from "vitest";
import { detectBinaryContent, detectLineEnding } from "../components/sftp/RemoteFileEditorModal";

describe("RemoteFileEditorModal helpers", () => {
  it("detects binary vs text content accurately", () => {
    expect(detectBinaryContent("worker_processes auto;\nhttp {}\n")).toBe(false);
    expect(detectBinaryContent("hello\x00world")).toBe(true);
    expect(detectBinaryContent("\x01\x02\x03\x04\x05\x06abc")).toBe(true);
    expect(detectBinaryContent("")).toBe(false);
  });

  it("detects CRLF vs LF line endings", () => {
    expect(detectLineEnding("line1\r\nline2\r\n")).toBe("CRLF");
    expect(detectLineEnding("line1\nline2\n")).toBe("LF");
    expect(detectLineEnding("single-line")).toBe("LF");
  });
});
