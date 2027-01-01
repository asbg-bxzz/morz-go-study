/* 生成棋盘渲染预览页 ref/render-preview.html（开发自查用，不发布） */
"use strict";
const fs = require("fs");
const path = require("path");
const I = require(path.join(__dirname, "..", "main.js"))._internal;

const src = fs.readFileSync(path.join(__dirname, "..", "samples", "demo.sgf"), "utf8");
const g = I.parseSGF(src);

function walk(k) { let n = g[0].root; for (let i = 0; i < k && n.children.length; i++) n = n.children[0]; return n; }
const nodes = { root: g[0].root, cap: walk(3), pass: walk(9), branch: walk(11), leaf: walk(12) };

let html = '<!DOCTYPE html><html lang="zh"><head><meta charset="utf-8"><title>围棋研究台渲染预览</title><style>';
html += 'body{margin:0;font-family:"Segoe UI",sans-serif;background:#f5f5f7;color:#333;display:flex;flex-wrap:wrap;gap:20px;padding:24px;align-items:flex-start;}';
html += 'figure{margin:0;background:#fff;border:1px solid #ddd;border-radius:10px;padding:14px;}figcaption{font-size:12px;color:#888;margin-top:6px;}';
html += '</style></head><body>';

const items = [
  ["root", "根节点（空盘 9 路）", { showCoords: true }],
  ["cap", "第 3 手·黑提白角部一子", { showCoords: true, showNums: true }],
  ["pass", "停一手后", { showCoords: true }],
  ["branch", "分支点+标记", { showCoords: true }],
  ["leaf", "主线末手", { showCoords: false }],
];
for (const [k, label, opt] of items) {
  const node = nodes[k];
  const b = I.boardFor(node, 19);
  const geo = I.renderBoardSVG(Object.assign({ n: b.n, grid: b.grid, marks: I.marksOf(node), lastMove: b.lastMove, numMap: b.numMap }, opt));
  html += "<figure>" + geo.svg + "<figcaption>" + label + "</figcaption></figure>";
}

// 19 路大盘：木色 / 暗色对照
const g19 = I.parseSGF("(;GM[1]FF[4]SZ[19];B[pd];W[dp];B[pp];W[dd];B[qk];W[dj])")[0].root;
const node19 = g19.children[0].children[0].children[0].children[0].children[0];
const b19 = I.boardFor(node19, 19);
html += "<figure>" + I.renderBoardSVG({ n: 19, grid: b19.grid, marks: I.marksOf(node19), lastMove: b19.lastMove, showCoords: true, wood: true }).svg + "<figcaption>19 路大盘（木色）</figcaption></figure>";
html += '<figure style="background:#1e1e24">' + I.renderBoardSVG({ n: 19, grid: b19.grid, marks: I.marksOf(node19), lastMove: b19.lastMove, showCoords: true, wood: false, showNums: true }).svg + '<figcaption style="color:#aaa">19 路·暗盘+手数</figcaption></figure>';

html += "</body></html>";
fs.writeFileSync(path.join(__dirname, "..", "ref", "render-preview.html"), html);
console.log("written ref/render-preview.html", html.length, "bytes");
