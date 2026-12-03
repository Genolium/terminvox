import { spawn } from "node:child_process";

const isWin = process.platform === "win32";
const npmCmd = isWin ? "npm.cmd" : "npm";

function launch(name, args) {
  const child = spawn(npmCmd, args, {
    stdio: "inherit",
    shell: isWin,
    env: { ...process.env }
  });
  child.on("error", (err) => {
    console.error(`[${name}] spawn failed:`, err.message);
    process.exitCode = 1;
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
  for (const child of [gateway, desktop]) {
    try {
      if (!child.killed) child.kill("SIGTERM");
    } catch {
      // Ignore already exited children
    }
  }
  setTimeout(() => process.exit(0), 200).unref();
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
