#!/usr/bin/env node
/**
 * MCSManager daemon 实例控制器 (socket.io API, 监听响应事件)
 * 用法: node mcctl.js overview          # 查看实例状态
 *       node mcctl.js command "<cmd>"   # 向实例控制台发命令
 *       node mcctl.js stop              # 优雅停止实例
 *       node mcctl.js open              # 启动实例
 *       node mcctl.js restart           # 重启实例
 */
const io = require("/opt/mcsmanager/daemon/node_modules/socket.io-client");

const DAEMON = "http://127.0.0.1:24444";
const KEY = "2bfb9b3a241246af3210397bb8c42819e2d6b86f28bb78e";
const UUID = "0ceb92052d5f45c4bb5f36f07f7a7ce5";

const action = process.argv[2] || "overview";
const arg = process.argv.slice(3).join(" ");

const socket = io(DAEMON, {
  auth: { key: KEY },
  transports: ["websocket"],
  reconnection: false,
  timeout: 8000,
});

let done = false;
const finish = (code = 0) => {
  if (done) return;
  done = true;
  socket.close();
  process.exit(code);
};
setTimeout(() => {
  console.error("[timeout] no response in 20s");
  finish(1);
}, 20000);

socket.on("connect_error", (e) => {
  console.error("[connect_error]", e.message);
  finish(1);
});

socket.on("disconnect", () => console.log("[disconnected]"));

// 监听所有 instance/* 响应
socket.on("instance/overview", (p) => {
  console.log("[overview]", JSON.stringify(p).slice(0, 1200));
  finish(0);
});
socket.on("instance/command", (p) => {
  console.log("[command-resp]", JSON.stringify(p).slice(0, 400));
  if (action === "command") finish(0);
});
socket.on("instance/stop", (p) => {
  console.log("[stop-resp]", JSON.stringify(p).slice(0, 400));
  if (action === "stop") finish(0);
});
socket.on("instance/open", (p) => {
  console.log("[open-resp]", JSON.stringify(p).slice(0, 400));
  if (action === "open") finish(0);
});
socket.on("instance/restart", (p) => {
  console.log("[restart-resp]", JSON.stringify(p).slice(0, 400));
  if (action === "restart") finish(0);
});
socket.on("instance/stdout", (p) => {
  // 终端输出, 只显示少量
  const s = JSON.stringify(p);
  if (s.length > 400) console.log("[stdout]", s.slice(0, 400) + "...");
  else console.log("[stdout]", s);
});

socket.on("connect", () => {
  console.log("[connected]");
  switch (action) {
    case "overview":
      socket.emit("instance/overview", {});
      break;
    case "command":
      socket.emit("instance/command", { instanceUuid: UUID, command: arg });
      break;
    case "stop":
      socket.emit("instance/stop", { instanceUuid: UUID });
      break;
    case "open":
      socket.emit("instance/open", { instanceUuid: UUID });
      break;
    case "restart":
      socket.emit("instance/restart", { instanceUuid: UUID });
      break;
    default:
      console.error("unknown action: " + action);
      finish(2);
  }
});