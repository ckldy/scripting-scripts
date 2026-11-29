/** 临时：验证 MITM 分流（媒体流剔除 / youtubei 保留） */
import { Script } from 'scripting';
import { narrowMitmHosts, isMitmPinningSensitive } from '../src/surge-service';

let pass = 0, fail = 0;
const check = (name: string, ok: boolean, detail?: any) => {
  if (ok) { pass++; console.log('  ✓ ' + name + (detail ? '  ' + JSON.stringify(detail) : '')); }
  else { fail++; console.log('  ✗ ' + name + (detail ? '  ' + JSON.stringify(detail) : '')); }
};

const haystack = [
  'youtube.enhance.ump = type=http-response,pattern=^https?://[\\w-]+\\.googlevideo\\.com/initplayback',
  'youtube.enhance.response = type=http-response,pattern=^https://youtubei\\.googleapis\\.com/youtubei/v1/player',
  'https://rr1---sn-abc.googlevideo.com/videoplayback?expire=1',
].join('\n');

const hosts = ['*.googlevideo.com', 'www.youtube.com', 'youtubei.googleapis.com', '*.ggpht.com'];
const r = narrowMitmHosts(hosts, haystack);
console.log('kept:', r.kept, 'dropped:', r.dropped);

check('默认安全模式将 *.googlevideo.com 移出 MITM（避免 Safari 证书钉扎断连）', !r.kept.some((h) => h.includes('googlevideo')) && r.dropped.includes('*.googlevideo.com'), r.dropped);
check('www.youtube.com 排除出 MITM（交由浏览器插件）', !r.kept.includes('www.youtube.com') && r.dropped.includes('www.youtube.com'));
check('youtubei 保留（客户端 Enhance 独占承载去广告与画中画/后台播放）', r.kept.includes('youtubei.googleapis.com'));
const rOpt = narrowMitmHosts(hosts, haystack, { includeGooglevideo: true });
check('显式开启 includeGooglevideo 时可保留 *.googlevideo.com', rOpt.kept.includes('*.googlevideo.com'));
check('媒体子域判定为钉扎敏感', isMitmPinningSensitive('rr1---sn-abc.googlevideo.com') === true);
check('非媒体域不敏感', isMitmPinningSensitive('youtubei.googleapis.com') === false);

console.log('RESULT ' + JSON.stringify({ pass, fail }));
Script.exit(fail > 0 ? 1 : 0);
