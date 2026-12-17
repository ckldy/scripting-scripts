// AdBlockHub 4.32.0 XHR 回归：responseText / responseType=json 的 YouTube API 响应清洗。
// 用法：node tools/test-adblockhub-xhr.js
const fs = require('fs');
const vm = require('vm');

const P = '/var/mobile/Library/Mobile Documents/iCloud~com~thomfang~Scripting/Documents/scripting-safari-extension/userscripts/AdBlockHub.user.js';
const code = fs.readFileSync(P, 'utf8');

let pass = 0, fail = 0;
function check(name, cond, extra) {
  if (cond) { pass++; console.log('✅', name); }
  else { fail++; console.log('❌', name, extra === undefined ? '' : extra); }
}

class FakeXHR {
  constructor() {
    this.readyState = 0;
    this.responseType = '';
    this._responseText = '';
    this._responseObj = null;
    this._url = '';
  }
  open(method, url) { this._url = String(url || ''); }
  send() {}
  get responseText() { return this._responseText; }
  get response() { return this.responseType === 'json' ? this._responseObj : this._responseText; }
}

class FakeResponse {
  json() { return Promise.resolve({}); }
  text() { return Promise.resolve('{}'); }
}

const doc = {
  readyState: 'complete',
  head: null,
  documentElement: { appendChild() {} },
  body: { className: '', classList: { contains: () => false, remove() {} } },
  getElementById() { return null; },
  querySelector() { return null; },
  querySelectorAll() { return []; },
  createElement() { return { id: '', style: {}, textContent: '', setAttribute() {}, remove() {} }; },
  addEventListener() {},
  removeEventListener() {},
};
doc.head = doc.documentElement;

const sandbox = {
  console,
  location: { hostname: 'www.youtube.com', href: 'https://www.youtube.com/watch?v=abc', hash: '' },
  navigator: { userActivation: { isActive: false, hasBeenActive: false } },
  document: doc,
  EventTarget: class { addEventListener() {} removeEventListener() {} },
  HTMLAnchorElement: class { constructor() { this.href = 'https://example.com/'; } click() {} },
  Response: FakeResponse,
  XMLHttpRequest: FakeXHR,
  MutationObserver: class { observe() {} disconnect() {} },
  setInterval() { return 1; },
  setTimeout() { return 1; },
  clearInterval() {},
  clearTimeout() {},
  URL,
  JSON: { parse: (t, r) => JSON.parse(t, r), stringify: (v) => JSON.stringify(v) },
  Object,
  Array,
  Math,
  String,
  Number,
  Date,
  RegExp,
  Error,
  TypeError,
  Promise,
  WeakMap,
  WeakSet,
  localStorage: { getItem() { return null; }, setItem() {} },
  sessionStorage: { getItem() { return null; }, setItem() {} },
};
sandbox.window = sandbox;
sandbox.self = sandbox;
sandbox.globalThis = sandbox;
sandbox.addEventListener = () => {};
sandbox.removeEventListener = () => {};
sandbox.open = () => null;

vm.createContext(sandbox);
let topLevelError = '';
try {
  vm.runInContext(code, sandbox, { timeout: 5000, filename: 'AdBlockHub.user.js' });
} catch (e) {
  topLevelError = e.message;
}
check('顶层执行不抛错', topLevelError === '', topLevelError);

// 1) responseText：/youtubei/v1/player 文本响应清洗
const xhrText = new sandbox.XMLHttpRequest();
xhrText.open('POST', 'https://www.youtube.com/youtubei/v1/player?key=x');
xhrText.readyState = 4;
xhrText._responseText = JSON.stringify({
  adPlacements: [1],
  playerAds: [2],
  adBreakHeartbeatParams: 'hb',
  streamingData: { formats: [1] },
});
const outText = xhrText.responseText;
let parsedText = null;
try { parsedText = JSON.parse(outText); } catch (_) {}
check('XHR responseText 返回已清洗 JSON', !!(parsedText && !('adPlacements' in parsedText) && !('playerAds' in parsedText)));
check('XHR responseText 保留 streamingData 与 adBreakHeartbeatParams', !!(parsedText && parsedText.streamingData && parsedText.adBreakHeartbeatParams === 'hb'));

// 2) responseType=json：/youtubei/v1/playlist 对象响应清洗
const xhrJson = new sandbox.XMLHttpRequest();
xhrJson.open('POST', 'https://www.youtube.com/youtubei/v1/playlist?list=x');
xhrJson.responseType = 'json';
xhrJson.readyState = 4;
xhrJson._responseObj = { contents: { adPlacements: [1], adSlots: [2], streamingData: { formats: [3] } } };
const outObj = xhrJson.response;
check('XHR responseType=json 剥离 playlist 广告字段', !!(outObj && outObj.contents && !('adPlacements' in outObj.contents) && !('adSlots' in outObj.contents) && !!(outObj.contents.streamingData)));

// 3) Shorts：reel_watch_sequence 的 adClientParams.isAd 条目被移除
const xhrShorts = new sandbox.XMLHttpRequest();
xhrShorts.open('POST', 'https://www.youtube.com/youtubei/v1/reel/reel_watch_sequence?key=x');
xhrShorts.responseType = 'json';
xhrShorts.readyState = 4;
xhrShorts._responseObj = {
  entries: [
    { command: { reelWatchEndpoint: { adClientParams: { isAd: true }, videoId: 'ad1' } } },
    { command: { reelWatchEndpoint: { adClientParams: { isAd: false }, videoId: 'ok1' } } },
  ],
};
const outShorts = xhrShorts.response;
check('XHR responseType=json 移除 Shorts adClientParams.isAd 条目', !!(outShorts && Array.isArray(outShorts.entries) && outShorts.entries.length === 1 && outShorts.entries[0].command.reelWatchEndpoint.videoId === 'ok1'));

// 4) 非白名单端点原样放行
const xhrGuide = new sandbox.XMLHttpRequest();
xhrGuide.open('POST', 'https://www.youtube.com/youtubei/v1/guide?key=x');
xhrGuide.responseType = 'json';
xhrGuide.readyState = 4;
xhrGuide._responseObj = { adPlacements: [1], playerAds: [2] };
const outGuide = xhrGuide.response;
check('XHR 非白名单端点原样放行', !!(outGuide && 'adPlacements' in outGuide && 'playerAds' in outGuide));

const st = sandbox.__LOCALDNS_ADBLOCK_STATUS__;
check('诊断包含 xhrPruned 计数且 > 0', !!(st && st.counts && typeof st.counts.xhrPruned === 'number' && st.counts.xhrPruned > 0), st && st.counts);

console.log(`\n===== ${pass} passed, ${fail} failed =====`);
process.exit(fail ? 1 : 0);
