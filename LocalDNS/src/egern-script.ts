/**
 * src/egern-script.ts
 *
 * 把 Egern 的 ESM 脚本（export default async function(ctx)）转换为 Surge 可执行脚本。
 * - 改写 export default 为内部入口
 * - 注入 ctx 适配层：request / response / env / respond / abort / http / storage /
 *   notify / device / app / script / lookupIP / compress
 * - 支持 http-request / http-response / cron / generic / event
 */

export interface EgernScriptConvertOptions {
  name: string;
  /** http-request | http-response | cron | generic | event */
  type: string;
  env?: Record<string, string>;
  requiresBody?: boolean;
  binaryBody?: boolean;
  cron?: string;
  sourceUrl?: string;
  /** 当脚本使用 ctx.compress 时内联的 pako 源码（纯 JS gzip/deflate） */
  pakoSource?: string;
  /** Egern 本地桥接令牌（ctx.ssh） */
  bridgeToken?: string;
}

function normalizeScriptType(t: string): string {
  const s = (t || '').toLowerCase();
  if (s === 'http-request' || s === 'http_request') return 'http-request';
  if (s === 'http-response' || s === 'http_response') return 'http-response';
  if (s === 'cron' || s === 'schedule') return 'cron';
  if (s === 'generic') return 'generic';
  if (s === 'event' || s === 'network') return 'event';
  return 'http-response';
}

export function transformEgernSource(source: string): string {
  let s = String(source || '').replace(/\r\n/g, '\n');
  const re = /\bexport\s+default\b/;
  if (re.test(s)) {
    s = s.replace(re, 'var __egernMain =');
  }
  // 去掉其他顶层 export 关键字，避免经典脚本语法错误
  s = s.replace(/^(\s*)export\s+(?=(const|let|var|function|class|async)\b)/gm, '$1');
  return s;
}

export function convertEgernScriptToSurge(source: string, opts: EgernScriptConvertOptions): string {
  const transformed = transformEgernSource(source);
  const nameJson = JSON.stringify(opts.name || 'egern');
  const typeJson = JSON.stringify(normalizeScriptType(opts.type));
  const envJson = JSON.stringify(opts.env || {});
  const bridgeTokenJson = JSON.stringify(opts.bridgeToken || '');
  const cronJson = opts.cron ? JSON.stringify(opts.cron) : 'undefined';
  const requiresBody = opts.requiresBody ? 'true' : 'false';
  const binaryBody = opts.binaryBody ? 'true' : 'false';
  const pakoInline = opts.pakoSource ? `\n  /* pako 2.1.0 (MIT) — inline for ctx.compress */\n  ${opts.pakoSource}\n` : '';
  const header =
    '// Auto-converted from Egern script' +
    (opts.sourceUrl ? ' (' + opts.sourceUrl + ')' : '') +
    '\n// Adapter: LocalDNS Egern -> Surge (v3)\n';

  const wrapper = `(function () {
  var __EGERN_NAME = ${nameJson};
  var __EGERN_TYPE = ${typeJson};
  var __EGERN_BRIDGE_BASE = 'http://127.0.0.1:9099';
  var __EGERN_BRIDGE_TOKEN = ${bridgeTokenJson};
  var __EGERN_ENV = (function () {
    var base = ${envJson};
    try {
      if (typeof __EGERN_WIDGET_ENV !== 'undefined' && __EGERN_WIDGET_ENV && typeof __EGERN_WIDGET_ENV === 'object') {
        for (var k in __EGERN_WIDGET_ENV) {
          if (Object.prototype.hasOwnProperty.call(__EGERN_WIDGET_ENV, k)) base[k] = __EGERN_WIDGET_ENV[k];
        }
      }
    } catch (e) {}
    return base;
  })();
  var __EGERN_REQUIRES_BODY = ${requiresBody};
  var __EGERN_BINARY_BODY = ${binaryBody};
  var __EGERN_CRON = ${cronJson};
  var __egernFinished = false;${pakoInline}

  function __egernDone(obj) {
    if (__egernFinished) return;
    __egernFinished = true;
    try { $done(obj || {}); } catch (e) { try { $done({}); } catch (e2) {} }
  }

  function __egernBytesToString(bytes) {
    if (bytes === undefined || bytes === null) return '';
    if (typeof bytes === 'string') return bytes;
    try {
      if (typeof TextDecoder === 'function') return new TextDecoder('utf-8').decode(bytes);
    } catch (e) {}
    var out = '';
    for (var i = 0; i < bytes.length; i++) out += String.fromCharCode(bytes[i]);
    try { return decodeURIComponent(escape(out)); } catch (e) { return out; }
  }

  function __egernStringToBytes(str) {
    str = String(str === undefined || str === null ? '' : str);
    try {
      if (typeof TextEncoder === 'function') return new TextEncoder().encode(str);
    } catch (e) {}
    var utf8 = unescape(encodeURIComponent(str));
    var out = new Uint8Array(utf8.length);
    for (var i = 0; i < utf8.length; i++) out[i] = utf8.charCodeAt(i);
    return out;
  }

  function __EgernHeaders(init) {
    this._map = {};
    if (!init) return;
    if (typeof init.forEach === 'function' && typeof init.get === 'function') {
      var self = this;
      init.forEach(function (v, k) { self.append(k, v); });
      return;
    }
    if (Array.isArray(init)) {
      for (var i = 0; i < init.length; i++) {
        var it = init[i];
        if (!it) continue;
        if (Array.isArray(it) && it.length >= 2) {
          this.append(it[0], it[1]);
        } else if (typeof it === 'object') {
          var f = it.field !== undefined ? it.field : it.name !== undefined ? it.name : it.key;
          var v = it.value !== undefined ? it.value : it.val;
          if (f !== undefined) this.append(f, v);
        }
      }
      return;
    }
    if (typeof init === 'object') {
      for (var k in init) {
        if (Object.prototype.hasOwnProperty.call(init, k)) this.append(k, init[k]);
      }
    }
  }
  __EgernHeaders.prototype._key = function (name) { return String(name).toLowerCase(); };
  __EgernHeaders.prototype._entry = function (name) {
    var k = this._key(name);
    if (!this._map[k]) this._map[k] = { name: String(name), values: [] };
    return this._map[k];
  };
  __EgernHeaders.prototype.get = function (name) {
    var e = this._map[this._key(name)];
    if (!e || !e.values.length) return null;
    return e.values.length === 1 ? e.values[0] : e.values.join(', ');
  };
  __EgernHeaders.prototype.getAll = function (name) {
    var e = this._map[this._key(name)];
    return e ? e.values.slice() : [];
  };
  __EgernHeaders.prototype.has = function (name) { return !!this._map[this._key(name)]; };
  __EgernHeaders.prototype.set = function (name, value) {
    var e = this._entry(name);
    e.name = String(name);
    if (Array.isArray(value)) {
      e.values = value.map(function (x) { return String(x); });
    } else {
      e.values = [String(value === undefined || value === null ? '' : value)];
    }
  };
  __EgernHeaders.prototype.append = function (name, value) {
    var e = this._entry(name);
    if (Array.isArray(value)) {
      for (var i = 0; i < value.length; i++) {
        if (value[i] !== undefined && value[i] !== null) e.values.push(String(value[i]));
      }
    } else if (value !== undefined && value !== null) {
      e.values.push(String(value));
    }
  };
  __EgernHeaders.prototype.delete = function (name) { delete this._map[this._key(name)]; };
  __EgernHeaders.prototype.forEach = function (cb, thisArg) {
    for (var k in this._map) {
      if (!Object.prototype.hasOwnProperty.call(this._map, k)) continue;
      var e = this._map[k];
      cb.call(thisArg, e.values.length === 1 ? e.values[0] : e.values.join(', '), e.name, this);
    }
  };
  __EgernHeaders.prototype.entries = function () {
    var out = [];
    for (var k in this._map) {
      if (!Object.prototype.hasOwnProperty.call(this._map, k)) continue;
      var e = this._map[k];
      out.push([e.name, e.values.length === 1 ? e.values[0] : e.values.join(', ')]);
    }
    return out;
  };
  __EgernHeaders.prototype.keys = function () {
    return this.entries().map(function (e) { return e[0]; });
  };
  __EgernHeaders.prototype.values = function () {
    return this.entries().map(function (e) { return e[1]; });
  };
  __EgernHeaders.prototype.toObject = function () {
    var out = {};
    for (var k in this._map) {
      if (!Object.prototype.hasOwnProperty.call(this._map, k)) continue;
      var e = this._map[k];
      out[e.name] = e.values.length === 1 ? e.values[0] : e.values.join(', ');
    }
    return out;
  };

  function __egernMakeHeaders(init) {
    var h = new __EgernHeaders(init);
    if (typeof Proxy === 'function') {
      try {
        return new Proxy(h, {
          get: function (target, prop) {
            if (typeof prop !== 'string') return target[prop];
            if (prop in target) {
              var val = target[prop];
              return typeof val === 'function' ? val.bind(target) : val;
            }
            var e = target._map[target._key(prop)];
            if (!e) return undefined;
            return e.values.length === 1 ? e.values[0] : e.values.slice();
          },
          set: function (target, prop, value) {
            if (typeof prop === 'string') {
              target.set(prop, value);
              return true;
            }
            target[prop] = value;
            return true;
          },
          deleteProperty: function (target, prop) {
            if (typeof prop === 'string') target.delete(prop);
            return true;
          },
          has: function (target, prop) {
            if (typeof prop !== 'string') return prop in target;
            if (prop in target) return true;
            return !!target._map[target._key(prop)];
          },
          ownKeys: function (target) {
            var keys = [];
            for (var k in target._map) {
              if (Object.prototype.hasOwnProperty.call(target._map, k)) keys.push(target._map[k].name);
            }
            return keys;
          },
          getOwnPropertyDescriptor: function (target, prop) {
            if (typeof prop === 'string' && target._map[target._key(prop)]) {
              var e = target._map[target._key(prop)];
              return {
                enumerable: true,
                configurable: true,
                value: e.values.length === 1 ? e.values[0] : e.values.slice()
              };
            }
            return undefined;
          }
        });
      } catch (e) {}
    }
    return h;
  }

  function __egernMakeBody(raw) {
    if (raw === undefined || raw === null) return null;
    var isBytes = typeof raw !== 'string' && typeof raw.length === 'number';
    var textPromise = null;
    function getText() {
      if (!textPromise) {
        textPromise = Promise.resolve(isBytes ? __egernBytesToString(raw) : String(raw));
      }
      return textPromise;
    }
    function getBytes() {
      return isBytes ? raw : __egernStringToBytes(String(raw));
    }
    var methods = {
      _egernBody: true,
      _raw: raw,
      _isBytes: isBytes,
      text: function () { return getText(); },
      json: function () {
        return getText().then(function (t) { return JSON.parse(t); });
      },
      arrayBuffer: function () {
        var b = getBytes();
        try {
          return Promise.resolve(b.buffer.slice(b.byteOffset || 0, (b.byteOffset || 0) + b.byteLength));
        } catch (e) {
          var copy = new Uint8Array(b.length);
          copy.set(b);
          return Promise.resolve(copy.buffer);
        }
      },
      getReader: function () {
        var done = false;
        return {
          read: function () {
            if (done) return Promise.resolve({ done: true, value: undefined });
            done = true;
            return getText().then(function (t) {
              return { done: false, value: __egernStringToBytes(t) };
            });
          },
          cancel: function () { done = true; return Promise.resolve(); },
          releaseLock: function () {}
        };
      }
    };
    if (typeof ReadableStream === 'function') {
      try {
        var sent = false;
        var rs = new ReadableStream({
          pull: function (controller) {
            if (sent) { controller.close(); return; }
            sent = true;
            controller.enqueue(getBytes());
            controller.close();
          }
        });
        for (var k in methods) {
          if (Object.prototype.hasOwnProperty.call(methods, k)) rs[k] = methods[k];
        }
        return rs;
      } catch (e) {}
    }
    return methods;
  }

  function __egernMakeReqRes(base, kind) {
    var rawBody = base && base.body !== undefined ? base.body : null;
    var bodyObj = __egernMakeBody(rawBody);
    var headers = __egernMakeHeaders((base && base.headers) || {});
    var obj = {
      method: base && base.method ? base.method : 'GET',
      url: base && base.url ? base.url : '',
      headers: headers,
      body: bodyObj,
      json: function () {
        return bodyObj ? bodyObj.json() : Promise.reject(new Error('empty body'));
      },
      text: function () { return bodyObj ? bodyObj.text() : Promise.resolve(''); },
      arrayBuffer: function () {
        return bodyObj ? bodyObj.arrayBuffer() : Promise.resolve(new ArrayBuffer(0));
      }
    };
    if (kind === 'response') {
      var st = base && base.status !== undefined ? base.status : base && base.statusCode;
      obj.status = st !== undefined ? Number(st) : 200;
    }
    return obj;
  }

  function __egernHeadersToObject(h) {
    if (!h) return undefined;
    if (typeof h.toObject === 'function') return h.toObject();
    if (Array.isArray(h)) {
      var out = {};
      for (var i = 0; i < h.length; i++) {
        var it = h[i];
        if (!it) continue;
        if (Array.isArray(it) && it.length >= 2) out[it[0]] = it[1];
        else if (it.field !== undefined) out[it.field] = it.value;
      }
      return out;
    }
    if (typeof h === 'object') return h;
    return undefined;
  }

  function __egernBodyToSurgeSync(body) {
    if (body === undefined || body === null) return undefined;
    if (typeof body === 'string') return body;
    if (body._egernBody) return body._isBytes ? body._raw : String(body._raw);
    if (typeof body === 'object' && typeof body.length === 'number') return body;
    if (typeof body === 'object') {
      try { return JSON.stringify(body); } catch (e) { return undefined; }
    }
    return String(body);
  }

  async function __egernResolveBody(body, binary) {
    if (body === undefined || body === null) return undefined;
    if (typeof body === 'string') return body;
    if (body._egernBody) {
      if (body._isBytes) return binary ? body._raw : __egernBytesToString(body._raw);
      return String(body._raw);
    }
    if (typeof body === 'object' && typeof body.text === 'function') {
      return await body.text();
    }
    if (typeof body === 'object' && typeof body.length === 'number') {
      return binary ? body : __egernBytesToString(body);
    }
    if (typeof body === 'object') {
      try { return JSON.stringify(body); } catch (e) { return undefined; }
    }
    return String(body);
  }

  async function __egernFinishRequest(result) {
    if (result === undefined || result === null) { __egernDone({}); return; }
    if (result.__egernAbort === true) { __egernDone({ abort: true }); return; }
    if (result.__egernRespond !== undefined) {
      var resp = result.__egernRespond || {};
      var outResp = { status: resp.status !== undefined ? resp.status : 200 };
      var h = __egernHeadersToObject(resp.headers);
      if (h) outResp.headers = h;
      var b = await __egernResolveBody(resp.body, __EGERN_BINARY_BODY);
      if (b !== undefined) outResp.body = b;
      __egernDone({ response: outResp });
      return;
    }
    var out = {};
    if (result.url !== undefined) out.url = result.url;
    if (result.headers !== undefined) out.headers = __egernHeadersToObject(result.headers) || {};
    if (result.body !== undefined) {
      if (__EGERN_REQUIRES_BODY) {
        var rb = await __egernResolveBody(result.body, __EGERN_BINARY_BODY);
        if (rb !== undefined) out.body = rb;
      } else {
        try { console.log('[egern-adapter] body returned without body_required; ignored'); } catch (e) {}
      }
    }
    __egernDone(out);
  }

  async function __egernFinishResponse(result) {
    if (result === undefined || result === null) { __egernDone({}); return; }
    if (result.__egernAbort === true) { __egernDone({ abort: true }); return; }
    var src = result.__egernRespond !== undefined ? result.__egernRespond : result;
    if (!src || typeof src !== 'object') { __egernDone({}); return; }
    var out = {};
    if (src.status !== undefined) out.status = src.status;
    if (src.headers !== undefined) out.headers = __egernHeadersToObject(src.headers) || {};
    if (src.body !== undefined) {
      if (__EGERN_REQUIRES_BODY) {
        var b = await __egernResolveBody(src.body, __EGERN_BINARY_BODY);
        if (b !== undefined) out.body = b;
      } else {
        try { console.log('[egern-adapter] body returned without body_required; ignored'); } catch (e) {}
      }
    }
    __egernDone(out);
  }

  function __egernHttp(method, url, options) {
    options = options || {};
    return new Promise(function (resolve, reject) {
      var opts = { url: url };
      if (options.headers !== undefined) opts.headers = __egernHeadersToObject(options.headers) || {};
      if (options.body !== undefined) opts.body = __egernBodyToSurgeSync(options.body);
      if (options.timeout !== undefined) {
        var ms = Number(options.timeout);
        if (ms > 0) opts.timeout = Math.max(1, Math.ceil(ms / 1000));
      }
      if (options.policy) opts.policy = options.policy;
      if (options.policyDescriptor) opts['policy-descriptor'] = options.policyDescriptor;
      if (options.redirect === 'manual' || options.redirect === 'error') opts['auto-redirect'] = false;
      if (options.insecureTls === true) opts.insecure = true;
      if (options.credentials === 'omit') opts['auto-cookie'] = false;
      var fn = $httpClient ? $httpClient[method] : null;
      if (typeof fn !== 'function') { reject(new Error('unsupported method: ' + method)); return; }
      fn.call($httpClient, opts, function (err, resp, data) {
        if (err) { reject(new Error(String(err))); return; }
        var status = resp && (resp.status !== undefined ? resp.status : resp.statusCode);
        var hdrs = __egernMakeHeaders((resp && resp.headers) || {});
        var body = __egernMakeBody(data === undefined || data === null ? '' : data);
        resolve({
          status: status !== undefined ? Number(status) : 0,
          headers: hdrs,
          body: body,
          text: function () { return body ? body.text() : Promise.resolve(''); },
          json: function () {
            return body ? body.json() : Promise.reject(new Error('empty body'));
          },
          arrayBuffer: function () {
            return body ? body.arrayBuffer() : Promise.resolve(new ArrayBuffer(0));
          },
          blob: function () {
            if (!body) return Promise.resolve(null);
            return body.text().then(function (t) {
              return {
                size: t.length,
                type: hdrs.get('content-type') || '',
                text: function () { return Promise.resolve(t); },
                arrayBuffer: function () { return Promise.resolve(__egernStringToBytes(t).buffer); }
              };
            });
          },
          formData: function () { return Promise.reject(new Error('formData not supported')); }
        });
      });
    });
  }

  var __egernHttpClient = {
    get: function (u, o) { return __egernHttp('get', u, o); },
    post: function (u, o) { return __egernHttp('post', u, o); },
    put: function (u, o) { return __egernHttp('put', u, o); },
    delete: function (u, o) { return __egernHttp('delete', u, o); },
    head: function (u, o) { return __egernHttp('head', u, o); },
    options: function (u, o) { return __egernHttp('options', u, o); },
    patch: function (u, o) { return __egernHttp('patch', u, o); }
  };

  function __egernStorageKey(k) { return 'egern:' + __EGERN_NAME + ':' + String(k); }
  var __egernStorage = {
    get: function (k) {
      try {
        var v = $persistentStore.read(__egernStorageKey(k));
        return v === undefined ? null : v;
      } catch (e) { return null; }
    },
    set: function (k, v) {
      try { $persistentStore.write(String(v), __egernStorageKey(k)); } catch (e) {}
    },
    delete: function (k) {
      try { $persistentStore.write(null, __egernStorageKey(k)); } catch (e) {}
    },
    getJSON: function (k) {
      var v = __egernStorage.get(k);
      if (v === null || v === undefined) return null;
      try { return JSON.parse(v); } catch (e) { return null; }
    },
    setJSON: function (k, v) { __egernStorage.set(k, JSON.stringify(v)); }
  };

  function __egernNotify(o) {
    o = o || {};
    var title = o.title !== undefined ? String(o.title) : '';
    var subtitle = o.subtitle !== undefined ? String(o.subtitle) : '';
    var body = o.body !== undefined ? String(o.body) : '';
    var opts;
    if (o.action && o.action.type === 'openUrl' && o.action.url) {
      opts = { action: 'open-url', url: String(o.action.url) };
    } else if (o.action && o.action.type === 'clipboard' && o.action.text !== undefined) {
      opts = { action: 'clipboard', text: String(o.action.text) };
    }
    try {
      if (opts && typeof $notification.post === 'function') {
        $notification.post(title, subtitle, body, opts);
      } else if (typeof $notification.post === 'function') {
        $notification.post(title, subtitle, body);
      }
    } catch (e) {}
  }

  function __egernDevice() {
    var net = typeof $network !== 'undefined' && $network ? $network : {};
    var wifi = net.wifi || {};
    var v4 = net.v4 || {};
    var v6 = net.v6 || {};
    var cell = net['cellular-data'] || {};
    return {
      cellular: {
        carrier: cell.carrier !== undefined ? cell.carrier : null,
        radio: cell.radio !== undefined ? cell.radio : null
      },
      wifi: {
        ssid: wifi.ssid !== undefined ? wifi.ssid : null,
        bssid: wifi.bssid !== undefined ? wifi.bssid : null
      },
      ipv4: {
        address: v4.primaryAddress !== undefined ? v4.primaryAddress : null,
        gateway: v4.primaryRouter !== undefined ? v4.primaryRouter : null,
        interface: v4.primaryInterface !== undefined ? v4.primaryInterface : null
      },
      ipv6: {
        address: v6.primaryAddress !== undefined ? v6.primaryAddress : null,
        interface: v6.primaryInterface !== undefined ? v6.primaryInterface : null
      },
      dnsServers: Array.isArray(net.dns) ? net.dns.slice() : []
    };
  }

  function __egernLookupIP(ip) {
    try {
      var out = { country: null, asn: null, organization: null };
      if (typeof $utils !== 'undefined' && $utils) {
        if (typeof $utils.geoip === 'function') out.country = $utils.geoip(ip);
        if (typeof $utils.ipasn === 'function') {
          var a = $utils.ipasn(ip);
          out.asn = a === null || a === undefined ? null : Number(a);
        }
        if (typeof $utils.ipaso === 'function') out.organization = $utils.ipaso(ip);
      }
      return out;
    } catch (e) { return null; }
  }

  function __egernCompressBytes(data) {
    try {
      if (data instanceof Uint8Array) return data;
      if (typeof ArrayBuffer !== 'undefined' && data instanceof ArrayBuffer) return new Uint8Array(data);
      if (typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView && ArrayBuffer.isView(data)) {
        return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
      }
      if (typeof data === 'string') return __egernStringToBytes(data);
      if (Array.isArray(data)) return new Uint8Array(data);
    } catch (e) {}
    return null;
  }

  function __egernPakoLib() {
    try {
      if (typeof pako !== 'undefined' && pako) return pako;
      if (typeof globalThis !== 'undefined' && globalThis.pako) return globalThis.pako;
    } catch (e) {}
    return null;
  }

  function __egernStreamBytes(bytes, isCompress, format) {
    return new Promise(function (resolve) {
      try {
        var Ctor = isCompress
          ? (typeof CompressionStream === 'function' ? CompressionStream : null)
          : (typeof DecompressionStream === 'function' ? DecompressionStream : null);
        if (!Ctor) return resolve(null);
        var stream = new Ctor(format);
        var writer = stream.writable.getWriter();
        var reader = stream.readable.getReader();
        try { writer.write(bytes).catch(function () {}); } catch (e) {}
        try { writer.close().catch(function () {}); } catch (e) {}
        var chunks = [];
        var total = 0;
        function pump() {
          reader.read().then(function (r) {
            if (r.done) {
              var out = new Uint8Array(total);
              var off = 0;
              for (var i = 0; i < chunks.length; i++) { out.set(chunks[i], off); off += chunks[i].length; }
              resolve(out);
              return;
            }
            var v = r.value instanceof Uint8Array ? r.value : new Uint8Array(r.value);
            chunks.push(v);
            total += v.length;
            pump();
          }).catch(function () { resolve(null); });
        }
        pump();
      } catch (e) { resolve(null); }
    });
  }

  function __egernCompressWith(pakoFn, isCompress, format, data) {
    var bytes = __egernCompressBytes(data);
    if (!bytes) return Promise.resolve(null);
    var lib = __egernPakoLib();
    if (lib && typeof lib[pakoFn] === 'function') {
      try {
        var out = lib[pakoFn](bytes);
        if (out instanceof Uint8Array) return Promise.resolve(out);
        if (out && typeof out.length === 'number') return Promise.resolve(new Uint8Array(out));
      } catch (e) {}
    }
    return __egernStreamBytes(bytes, isCompress, format).then(function (res) {
      if (res) return res;
      if (pakoFn === 'ungzip') {
        try {
          var legacy = typeof $utils !== 'undefined' && $utils && typeof $utils.ungzip === 'function'
            ? $utils.ungzip(bytes)
            : null;
          if (typeof legacy === 'string') legacy = __egernStringToBytes(legacy);
          if (legacy instanceof Uint8Array) return legacy;
        } catch (e) {}
      }
      return null;
    });
  }

  function __egernBrotli(mode, data) {
    var bytes = __egernCompressBytes(data);
    if (!bytes) return Promise.resolve(null);
    try {
      var lib = typeof Brotli !== 'undefined' ? Brotli : (typeof globalThis !== 'undefined' ? globalThis.Brotli : null);
      if (lib) {
        var fn = mode === 'compress'
          ? (lib.compress || lib.brotliCompress)
          : (lib.decompress || lib.brotliDecompress);
        if (typeof fn === 'function') {
          var out = fn(bytes);
          if (out && typeof out.then === 'function') {
            return out.then(function (r) {
              if (r instanceof Uint8Array) return r;
              return r && typeof r.length === 'number' ? new Uint8Array(r) : null;
            }).catch(function () { return null; });
          }
          if (out instanceof Uint8Array) return Promise.resolve(out);
          if (out && typeof out.length === 'number') return Promise.resolve(new Uint8Array(out));
        }
      }
    } catch (e) {}
    try {
      if (typeof console !== 'undefined' && console.warn) {
        console.warn('[egern-adapter] ctx.compress.' + (mode === 'compress' ? 'brotli' : 'unbrotli') + ' 需要可用的 Brotli 实现，当前环境不支持');
      }
    } catch (e) {}
    return Promise.resolve(null);
  }

  var __egernCompress = {
    gzip: function (data) { return __egernCompressWith('gzip', true, 'gzip', data); },
    gunzip: function (data) { return __egernCompressWith('ungzip', false, 'gzip', data); },
    deflate: function (data) { return __egernCompressWith('deflate', true, 'deflate', data); },
    inflate: function (data) { return __egernCompressWith('inflate', false, 'deflate', data); },
    brotli: function (data) { return __egernBrotli('compress', data); },
    unbrotli: function (data) { return __egernBrotli('decompress', data); }
  };

  // ==================== Egern 本地桥（ctx.ssh） ====================
  var __EGERN_B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  function __egernBytesToBase64(bytes) {
    try {
      if (typeof btoa === 'function') {
        var bin = '';
        for (var i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
        return btoa(bin);
      }
    } catch (e) {}
    var out = '';
    for (var j = 0; j < bytes.length; j += 3) {
      var b0 = bytes[j];
      var b1 = j + 1 < bytes.length ? bytes[j + 1] : 0;
      var b2 = j + 2 < bytes.length ? bytes[j + 2] : 0;
      out += __EGERN_B64.charAt(b0 >> 2);
      out += __EGERN_B64.charAt(((b0 & 3) << 4) | (b1 >> 4));
      out += j + 1 < bytes.length ? __EGERN_B64.charAt(((b1 & 15) << 2) | (b2 >> 6)) : '=';
      out += j + 2 < bytes.length ? __EGERN_B64.charAt(b2 & 63) : '=';
    }
    return out;
  }
  function __egernBase64ToBytes(b64) {
    var s = String(b64 || '').replace(/[^A-Za-z0-9+/=]/g, '');
    try {
      if (typeof atob === 'function') {
        var bin = atob(s);
        var arr = new Uint8Array(bin.length);
        for (var i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
        return arr;
      }
    } catch (e) {}
    var out = [];
    for (var j = 0; j < s.length; j += 4) {
      var c0 = __EGERN_B64.indexOf(s.charAt(j));
      var c1 = __EGERN_B64.indexOf(s.charAt(j + 1));
      var c2 = __EGERN_B64.indexOf(s.charAt(j + 2));
      var c3 = __EGERN_B64.indexOf(s.charAt(j + 3));
      if (c0 < 0 || c1 < 0) break;
      out.push(((c0 << 2) | (c1 >> 4)) & 255);
      if (c2 >= 0) {
        out.push(((c1 << 4) | (c2 >> 2)) & 255);
        if (c3 >= 0) out.push(((c2 << 6) | c3) & 255);
      }
    }
    return new Uint8Array(out);
  }
  function __egernBridgeBase() {
    try {
      var b = __EGERN_ENV && __EGERN_ENV.LOCALDNS_BASE_URL ? String(__EGERN_ENV.LOCALDNS_BASE_URL) : '';
      if (!b) b = (typeof __EGERN_BRIDGE_BASE !== 'undefined' && __EGERN_BRIDGE_BASE) ? String(__EGERN_BRIDGE_BASE) : 'http://127.0.0.1:9099';
      return b.replace(/\\/+$/, '');
    } catch (e) { return 'http://127.0.0.1:9099'; }
  }
  function __egernBridgeHttpClientPost(url, headers, body) {
    return new Promise(function (resolve, reject) {
      try {
        if (typeof $httpClient === 'undefined' || !$httpClient || typeof $httpClient.post !== 'function') {
          reject(new Error('LocalDNS bridge: httpClient unavailable'));
          return;
        }
        $httpClient.post({ url: url, headers: headers, body: body }, function (err, resp, data) {
          if (err) { reject(new Error(String(err))); return; }
          var txt = data === undefined || data === null ? '' : String(data);
          try { resolve(JSON.parse(txt)); } catch (e) { reject(new Error('LocalDNS bridge: invalid response')); }
        });
      } catch (e) { reject(e); }
    });
  }
  function __egernBridgePost(path, payload) {
    var url = __egernBridgeBase() + path;
    var body = JSON.stringify(payload || {});
    var headers = { 'Content-Type': 'application/json', 'X-LocalDNS-Bridge': __EGERN_BRIDGE_TOKEN || '' };
    var promise;
    if (typeof fetch === 'function') {
      promise = fetch(url, { method: 'POST', headers: headers, body: body }).then(function (r) {
        return r.text();
      }).then(function (t) {
        var data = null;
        try { data = JSON.parse(t); } catch (e) {}
        if (!data) throw new Error('LocalDNS bridge: empty response');
        return data;
      }).catch(function (e) {
        return __egernBridgeHttpClientPost(url, headers, body);
      });
    } else {
      promise = __egernBridgeHttpClientPost(url, headers, body);
    }
    return promise.then(function (data) {
      if (!data || data.success === false) throw new Error((data && data.error) || 'LocalDNS bridge error');
      return data;
    });
  }
  var __egernSsh = {
    connect: function (config) {
      var cfg = config || {};
      return __egernBridgePost('/api/v1/egern/ssh/connect', {
        host: cfg.host, port: cfg.port, username: cfg.username,
        password: cfg.password, privateKey: cfg.privateKey, passphrase: cfg.passphrase, timeout: cfg.timeout
      }).then(function (res) {
        var sid = res.sessionId;
        function postSftp(op, extra) {
          var p = { sessionId: sid, op: op };
          if (extra) for (var k in extra) p[k] = extra[k];
          return __egernBridgePost('/api/v1/egern/ssh/sftp', p).then(function (r) { return r.result; });
        }
        function encodeData(data) {
          if (data instanceof Uint8Array) return { data: __egernBytesToBase64(data), encoding: 'base64' };
          if (data && typeof ArrayBuffer !== 'undefined' && ArrayBuffer.isView && ArrayBuffer.isView(data)) {
            return { data: __egernBytesToBase64(new Uint8Array(data.buffer, data.byteOffset, data.byteLength)), encoding: 'base64' };
          }
          if (data && typeof data === 'object') return { data: JSON.stringify(data), encoding: 'utf8' };
          return { data: String(data === undefined || data === null ? '' : data), encoding: 'utf8' };
        }
        return {
          exec: function (command, options) {
            options = options || {};
            return __egernBridgePost('/api/v1/egern/ssh/exec', {
              sessionId: sid, command: String(command), stdin: options.stdin,
              env: options.env, encoding: options.encoding || 'utf8', inShell: options.inShell === true
            }).then(function (r) {
              var out = r.result || {};
              var code = out.code === undefined ? 0 : Number(out.code);
              if (out.encoding === 'binary') {
                return { code: code, stdout: __egernBase64ToBytes(out.stdout || ''), stderr: __egernBase64ToBytes(out.stderr || '') };
              }
              return { code: code, stdout: out.stdout === undefined ? '' : String(out.stdout), stderr: out.stderr === undefined ? '' : String(out.stderr) };
            });
          },
          sftp: function () {
            return Promise.resolve({
              readFile: function (path, encoding) {
                var enc = typeof encoding === 'string' ? encoding : (encoding && encoding.encoding ? encoding.encoding : '');
                return postSftp('readFile', { path: String(path), encoding: enc }).then(function (res) {
                  if (String(enc).toLowerCase() === 'utf8') return res && res.data !== undefined ? String(res.data) : '';
                  return __egernBase64ToBytes(res && res.base64 ? res.base64 : '');
                });
              },
              writeFile: function (path, data, options) {
                var enc = encodeData(data);
                var payload = { path: String(path), data: enc.data, encoding: enc.encoding };
                if (options && options.mode !== undefined) payload.mode = options.mode;
                return postSftp('writeFile', payload).then(function () { return undefined; });
              },
              appendFile: function (path, data, options) {
                var enc = encodeData(data);
                var payload = { path: String(path), data: enc.data, encoding: enc.encoding };
                if (options && options.mode !== undefined) payload.mode = options.mode;
                return postSftp('appendFile', payload).then(function () { return undefined; });
              },
              readdir: function (path) { return postSftp('readdir', { path: String(path) }); },
              mkdir: function (path) { return postSftp('mkdir', { path: String(path) }).then(function () { return undefined; }); },
              rm: function (path) { return postSftp('rm', { path: String(path) }).then(function () { return undefined; }); },
              rename: function (oldPath, newPath) { return postSftp('rename', { path: String(oldPath), newPath: String(newPath) }).then(function () { return undefined; }); },
              close: function () { return postSftp('close', {}).then(function () { return undefined; }); }
            });
          },
          close: function () {
            return __egernBridgePost('/api/v1/egern/ssh/close', { sessionId: sid }).then(function () { return undefined; });
          }
        };
      });
    }
  };

  var ctx = {
    script: { name: __EGERN_NAME },
    env: __EGERN_ENV,
    app: {
      version: (typeof $environment !== 'undefined' && $environment && ($environment['surge-version'] || $environment.surgeVersion)) || '',
      language: (typeof $environment !== 'undefined' && $environment && $environment.language) || 'zh-CN'
    },
    device: __egernDevice(),
    cron: __EGERN_TYPE === 'cron' ? __EGERN_CRON : undefined,
    widgetFamily: (typeof __EGERN_WIDGET_FAMILY !== 'undefined' ? __EGERN_WIDGET_FAMILY : undefined),
    request: undefined,
    response: undefined,
    http: __egernHttpClient,
    storage: __egernStorage,
    notify: __egernNotify,
    lookupIP: __egernLookupIP,
    compress: __egernCompress,
    ssh: __egernSsh,
    respond: function (resp) { return { __egernRespond: resp || {} }; },
    abort: function () { return { __egernAbort: true }; }
  };

  ${transformed}
  ;

  (async function () {
    try {
      if (__EGERN_TYPE === 'http-request') {
        if (typeof $request !== 'undefined' && $request) ctx.request = __egernMakeReqRes($request, 'request');
        var r1 = await __egernMain(ctx);
        await __egernFinishRequest(r1);
      } else if (__EGERN_TYPE === 'http-response') {
        if (typeof $request !== 'undefined' && $request) ctx.request = __egernMakeReqRes($request, 'request');
        if (typeof $response !== 'undefined' && $response) ctx.response = __egernMakeReqRes($response, 'response');
        var r2 = await __egernMain(ctx);
        await __egernFinishResponse(r2);
      } else {
        var r3 = await __egernMain(ctx);
        if (__EGERN_TYPE === 'generic') __egernDone(r3 || {});
        else __egernDone({});
      }
    } catch (e) {
      try { console.log('[egern-adapter] ' + (e && e.stack ? e.stack : String(e))); } catch (e2) {}
      __egernDone({});
    }
  })();
})();
`;

  return header + wrapper;
}
