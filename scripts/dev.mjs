import { spawn } from "node:child_process";

const isWin = process.platform === "win32";
const npmCmd = isWin ? "npm.cmd" : "npm";

function launch(name, args) {
  const child = spawn(npmCmd, args, {
    stdio: "inherit",
    shell: isWin,
    env: { ...process.env }
  });
  child.on("exit", (code) => {
    if (code && code !== 0) {
      console.error(`[${name}] exited with code ${code}`);
      process.exitCode = code;
    }
  });
  return child;
}

const gateway = launch("gateway", ["run", "dev", "--workspace=@terminvox/gateway"]);
const desktop = launch("desktop", ["run", "dev", "--workspace=@terminvox/desktop"]);

function shutdown() {
  gateway.kill();
  desktop.kill();
  process.exit(0);
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
