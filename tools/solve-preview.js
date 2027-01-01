/* 生成做题模式预览页：题面 / 试错 / 正解 三张 VW 局部棋盘。 */
"use strict";
const fs = require("fs");
const I = require("../main.js")._internal;

const src = fs.readFileSync(__dirname + "/../samples/tsumego.sgf", "utf8");
const g = I.parseSGF(src);
const root = g[0].root;
const vw = I.vwBoxOf([root]);
const st0 = I.boardFor(root, 19);
const ans = root.children[0];
const after = I.boardFor(ans, 19);

console.log("题目识别:", I.isProblemSGF(root));
console.log("VW 窗口:", JSON.stringify(vw));
console.log("正解手合法:", !after.error, "落子(2,1)黑子:", after.grid[9 * 1 + 2] === 1);
console.log("题面 bb/db 空:", st0.grid[9 * 1 + 1] === 0 && st0.grid[9 * 1 + 3] === 0,
  "cb 空:", st0.grid[9 * 1 + 2] === 0,
  "白墙在位:", st0.grid[9 * 0 + 1] === 2 && st0.grid[9 * 2 + 2] === 2);

/* 试错：黑点错处 (1,1)，仅显示不落谱 */
const missGrid = Int8Array.from(st0.grid);
const tr = I.playMove(missGrid, 9, 1, 1, 1, st0.ko);
const geoMiss = tr.ok
  ? I.renderBoardSVG({ n: st0.n, grid: missGrid, showCoords: true, wood: true, vw: vw, marks: [{ t: "cross", x: 1, y: 1 }] })
  : null;
if (!tr.ok) console.log("试错手非法:", tr.reason);

const geo0 = I.renderBoardSVG({ n: st0.n, grid: st0.grid, showCoords: true, wood: true, vw: vw });
const geo1 = I.renderBoardSVG({
  n: after.n, grid: after.grid, showCoords: true, wood: true, vw: vw,
  lastMove: after.lastMove, marks: [{ t: "triangle", x: 2, y: 1 }],
});

let html = '<!DOCTYPE html><html lang="zh"><head><meta charset="utf-8"><title>做题模式预览</title>' +
  '<style>body{margin:0;font-family:"Segoe UI",sans-serif;background:#f5f5f7;color:#333;display:flex;flex-wrap:wrap;gap:20px;padding:24px;align-items:flex-start}' +
  'figure{margin:0;background:#fff;border:1px solid #ddd;border-radius:10px;padding:14px}' +
  'figcaption{font-size:12px;color:#888;margin-top:6px;max-width:230px}</style></head><body>';
html += "<figure>" + geo0.svg + "<figcaption>题面（VW 局部视图，打开自动进入做题模式）</figcaption></figure>";
if (geoMiss) html += "<figure>" + geoMiss.svg + "<figcaption>试错：不在答案树中——叉标记仅显示，不落谱</figcaption></figure>";
html += "<figure>" + geo1.svg + "<figcaption>正解 B[cb]：命中答案树，顺着走并标记</figcaption></figure>";
html += "</body></html>";
fs.writeFileSync(__dirname + "/../ref/solve-preview.html", html);
console.log("written ref/solve-preview.html", html.length, "bytes");
