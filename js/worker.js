// Pyodide（ブラウザで動く Python）で marsapp を動かす Web Worker。
// 画面からの要求 {id, req} に、marsapp.webapi.handle の応答 {id, res} を返す。
// 準備の途中経過は {type: 'progress', text}、準備ができたら {type: 'ready', info}、失敗は {type: 'fatal', text}。

import { loadPyodide } from '../pyodide/pyodide.mjs';

const APP_DIR = '/home/pyodide/app';
let handle = null;
const queue = [];

function progress(text) {
  self.postMessage({ type: 'progress', text });
}

async function boot() {
  progress('Python（Pyodide）を読み込んでいます…');
  const pyodide = await loadPyodide({ indexURL: new URL('../pyodide/', import.meta.url).href });
  progress('運賃計算のデータを読み込んでいます…');
  const res = await fetch(new URL('../py/marsapp.zip', import.meta.url));
  if (!res.ok) throw new Error(`marsapp.zip を読めません（${res.status}）`);
  pyodide.unpackArchive(await res.arrayBuffer(), 'zip', { extractDir: APP_DIR });
  pyodide.runPython(`import sys\nsys.path.insert(0, ${JSON.stringify(APP_DIR)})`);
  progress('駅・路線の索引を作っています…');
  const webapi = pyodide.pyimport('marsapp.webapi');
  handle = webapi.handle;
  const info = JSON.parse(handle(JSON.stringify({ op: 'info' })));
  self.postMessage({ type: 'ready', info, python: pyodide.version });
  while (queue.length) run(queue.shift());
}

function run(msg) {
  let res;
  try {
    res = JSON.parse(handle(JSON.stringify(msg.req)));
  } catch (e) {
    res = { ok: false, error: String(e && e.message || e) };
  }
  self.postMessage({ id: msg.id, res });
}

self.onmessage = (event) => {
  const msg = event.data;
  if (!msg || msg.id === undefined) return;
  if (handle) run(msg);
  else queue.push(msg);
};

boot().catch((e) => {
  self.postMessage({ type: 'fatal', text: String(e && e.stack || e) });
});
