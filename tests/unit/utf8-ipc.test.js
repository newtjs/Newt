'use strict';
const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');

const os = require('node:os');
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'newt-utf8-test-'));
const MAIN_SOCK = path.join(DIR, 'main.sock');
const WORKER_SOCK = path.join(DIR, 'worker.sock');
for (const p of [MAIN_SOCK, WORKER_SOCK]) { try { fs.unlinkSync(p); } catch (e) {} }

process.env.NEWT_IPC_SOCKET = MAIN_SOCK;
process.env.NEWT_IPC_WORKER_SOCKET = WORKER_SOCK;
process.env.NEWT_IPC_TOKEN = 'testtoken';
process.env.NEWT_APP_DIR = DIR;

const results = [];
function check(name, ok, detail) {
  results.push(ok);
  console.log('[UTF8] ' + (ok ? 'PASS' : 'FAIL') + ' ' + name + ' :: ' + detail);
}
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }
function encPayload(value) { return JSON.stringify({ __newtPayload__: true, value: value }); }
function frame(channel, value) {
  return JSON.stringify({ channel: channel, data: encPayload([value]) }) + '\n';
}

let mainSock = null;
let workerSock = null;
const workerReplies = [];

async function main() {
  const mainServer = net.createServer((s) => { mainSock = s; });
  const workerServer = net.createServer((s) => {
    workerSock = s;
    let buf = '';
    s.on('data', (chunk) => {
      buf += chunk.toString('utf8');
      let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        if (line.trim()) { try { workerReplies.push(JSON.parse(line)); } catch (e) {} }
      }
    });
  });
  await Promise.all([
    new Promise((r) => mainServer.listen(MAIN_SOCK, r)),
    new Promise((r) => workerServer.listen(WORKER_SOCK, r))
  ]);

  const newt = require(path.join(__dirname, '..', '..', 'packages', 'newt', 'index.js'));
  const received = [];
  newt.ipcRenderer.on('t:msg', (_event, value) => received.push(value));
  newt.ipcMain.handle('probe:echo', (_event, value) => value);
  await newt.app.whenReady();
  await sleep(300);
  check('connect', !!mainSock && !!workerSock, 'both client sockets connected');

  const nextValue = async (idx) => {
    for (let i = 0; i < 40 && received.length <= idx; i++) await sleep(50);
    return received[idx];
  };


  mainSock.write(frame('t:msg', 'hello ascii'));
  check('ASCII', (await nextValue(0)) === 'hello ascii', JSON.stringify(received[0]));


  const uni = 'mañana 🌸 日本語 — café áéíóú';
  mainSock.write(frame('t:msg', uni));
  check('accents+emoji', (await nextValue(1)) === uni, JSON.stringify(received[1]));


  const splitFrame = Buffer.from(frame('t:msg', 'a🌸b'), 'utf8');
  const emojiAt = splitFrame.indexOf(0xF0);
  mainSock.write(splitFrame.subarray(0, emojiAt + 2));
  await sleep(80);
  mainSock.write(splitFrame.subarray(emojiAt + 2));
  check('split multibyte entre chunks', (await nextValue(2)) === 'a🌸b', JSON.stringify(received[2]));


  mainSock.write(frame('t:msg', 'uno') + frame('t:msg', 'dos') + frame('t:msg', 'tres'));
  await sleep(400);
  check('varios mensajes en un chunk',
    received[3] === 'uno' && received[4] === 'dos' && received[5] === 'tres',
    JSON.stringify(received.slice(3, 6)));


  const longFrame = Buffer.from(frame('t:msg', 'x'.repeat(5000) + '🌸'), 'utf8');
  mainSock.write(longFrame.subarray(0, 2500));
  await sleep(80);
  mainSock.write(longFrame.subarray(2500));
  const longVal = await nextValue(6);
  check('mensaje largo partido', typeof longVal === 'string' && longVal.length === 5002 && longVal.endsWith('🌸'),
    'len=' + (longVal && longVal.length));


  const rendererFrame = JSON.stringify({ channel: 'newt:rendererEvent', data: encPayload({ channel: 't:msg', args: ['via-renderer'] }) }) + '\n';
  workerSock.write(rendererFrame);
  check('rendererEvent', (await nextValue(7)) === 'via-renderer', JSON.stringify(received[7]));


  const reqFrame = Buffer.from(JSON.stringify({ id: 77, channel: 'probe:echo', data: encPayload('echo🌸á') }) + '\n', 'utf8');
  const eAt = reqFrame.indexOf(0xF0);
  workerSock.write(reqFrame.subarray(0, eAt + 1));
  await sleep(80);
  workerSock.write(reqFrame.subarray(eAt + 1));
  await sleep(600);
  const reply = workerReplies.find((r) => r.id === 77);
  let replyVal = null;
  if (reply && typeof reply.result === 'string') {
    try { replyVal = JSON.parse(reply.result).value; } catch (e) {}
  }
  check('Node->peer reply with split UTF-8', replyVal === 'echo🌸á', JSON.stringify(replyVal));


  const tail = frame('t:msg', 'cola-final').trimEnd();
  mainSock.write(tail);
  await sleep(120);
  mainSock.end();
  const tailVal = await nextValue(8);
  check('EOF sin newline (flush)', tailVal === 'cola-final', JSON.stringify(tailVal));

  await sleep(300);
  const passed = results.filter(Boolean).length;
  console.log('[UTF8] SUMMARY ' + passed + '/' + results.length + ' PASS');
  console.log('[UTF8] DONE');
  try { fs.rmSync(DIR, { recursive: true, force: true }); } catch (e) {}
  process.exit(passed === results.length ? 0 : 1);
}

main().catch((e) => { console.error('[UTF8] FATAL ' + e + '\n' + (e.stack || '')); process.exit(2); });
