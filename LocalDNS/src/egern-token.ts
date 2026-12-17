/**
 * src/egern-token.ts
 *
 * Egern 本地桥接令牌与回环地址辅助（egern-bridge / surge-service 共用，避免循环依赖）
 */

import type { SurgeDatabase } from './surge-db';

export function isLoopbackAddress(addr: string | null | undefined): boolean {
  const a = String(addr || '').trim().toLowerCase();
  if (!a) return false;
  if (a === '127.0.0.1' || a === '::1' || a === '::ffff:127.0.0.1') return true;
  if (a.startsWith('127.')) return true;
  if (a.startsWith('::ffff:127.')) return true;
  return false;
}

/** 读取或首次生成 Egern 本地桥接令牌（持久化在 optimization_flags） */
export async function getEgernBridgeToken(db: SurgeDatabase): Promise<string> {
  let token = '';
  try {
    token = await db.getOptimizationFlag('egern_bridge_token', '');
  } catch {}
  if (token && token.length >= 16) return token;
  const seed = `${Date.now()}-${Math.random()}-${Math.random()}-${typeof Script !== 'undefined' && Script?.name ? Script.name : 'localdns'}`;
  let hex = '';
  try {
    hex = Crypto.sha256(Data.fromRawString(seed, 'utf-8')).toHexString();
  } catch {
    hex = seed.replace(/[^a-zA-Z0-9]/g, '');
  }
  token = `egb_${hex.slice(0, 32)}`;
  try {
    await db.setOptimizationFlag('egern_bridge_token', token);
  } catch {}
  return token;
}
