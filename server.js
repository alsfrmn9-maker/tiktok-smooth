const { execFile, spawnSync } = require("child_process");
const os = require("os");

function hasFfmpeg() {
  const check = spawnSync("ffmpeg", ["-version"], { stdio: "ignore" });
  return check.status === 0;
}
