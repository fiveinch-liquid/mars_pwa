// Web Worker（js/worker.js）の marsapp.webapi を呼ぶ。call(op, 引数) → Promise<応答>。
// 応答が {ok: false} なら Error（message は応答の error）で失敗させる。

let worker = null;
let nextId = 1;
const pending = new Map();
let readyResolve;
let readyReject;
export const ready = new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
const listeners = { progress: [] };

export function onProgress(fn) {
  listeners.progress.push(fn);
}

export function start() {
  if (worker) return ready;
  worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  worker.onmessage = (event) => {
    const msg = event.data || {};
    if (msg.type === 'progress') {
      listeners.progress.forEach((fn) => fn(msg.text));
    } else if (msg.type === 'ready') {
      readyResolve(msg);
    } else if (msg.type === 'fatal') {
      readyReject(new Error(msg.text));
    } else if (msg.id !== undefined && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.res && msg.res.ok) resolve(msg.res);
      else {
        const err = new Error((msg.res && msg.res.error) || '不明なエラー');
        err.response = msg.res;
        reject(err);
      }
    }
  };
  worker.onerror = (event) => readyReject(new Error(event.message || 'Worker を起動できません'));
  return ready;
}

export function call(op, args = {}) {
  start();
  const id = nextId++;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    worker.postMessage({ id, req: { op, ...args } });
  });
}
