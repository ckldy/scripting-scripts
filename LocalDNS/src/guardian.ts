import { Script } from 'scripting';
import { LocalDnsServer } from './server';
import { CacheManager } from './cache';

export type KeepAliveMode = 'audio' | 'location' | 'audioAndLocation';
export type KeepAliveResource = 'audio' | 'location';

export interface KeepAliveResourceState {
  status: string;
  lastFailure: string | null;
}

export interface GuardianStatus {
  enabled: boolean;
  keeperStatus: string;
  keeperActive: boolean;
  keeperRequested: boolean;
  lastFailure: string | null;
  keepAliveMode: KeepAliveMode;
  requestedMode: string | null;
  activeModes: string[];
  modeStates: Record<string, KeepAliveResourceState> | null;
  locationAuthorization: string | null;
  serverRunning: boolean;
  serverPort: number;
  autoHealedCount: number;
  uptimeSeconds: number;
  startedAt: number;
  lastCheckAt: number;
}

const KEEPALIVE_MODE_KEY = 'localdns_keepalive_mode';

function modeResources(mode: KeepAliveMode): KeepAliveResource[] {
  return mode === 'audioAndLocation' ? ['audio', 'location'] : [mode];
}

function normalizeKeepAliveMode(value: any): KeepAliveMode {
  return value === 'location' || value === 'audioAndLocation' ? value : 'audio';
}

export function keepAliveModeLabel(mode: KeepAliveMode): string {
  if (mode === 'location') return '位置（定位）';
  if (mode === 'audioAndLocation') return '音频 + 位置';
  return '音频';
}

/**
 * LocalDNS 进程守护引擎 (ProcessGuardian)
 *
 * 核心目标：彻底根除 iOS 锁屏或切入后台后被系统杀死的现象
 *
 * 三大防线：
 * 1. 【高频智能看门狗】：每 6 秒巡检 BackgroundKeeper 与端口状态，遇打断（来电/音视频通知）秒级自愈拉起保活
 * 2. 【生命周期加固】：监听 onMinimize 与 onResume，切出瞬间主动强化保活并做内存整理（防 Jetsam 杀手）
 * 3. 【服务端口热备拉起】：检测到 HTTP/DoH 端口意外被杀时原地复活重启
 */
export class ProcessGuardian {
  private static instance: ProcessGuardian;
  private enabled = true;
  private watchdogTimer: any = null;
  private autoHealedCount = 0;
  private startedAt = Date.now();
  private lastCheckAt = Date.now();
  private isChecking = false;
  private hooksRegistered = false;
  private consecutiveProbeFails = 0;
  private keepAliveMode: KeepAliveMode;
  private locationAuthMode: string | null = null;
  private locationStreamStarted = false;
  private lastLocationAttemptAt = 0;
  private lastKeeperFailure: string | null = null;
  private modeExplicit = false;

  private constructor() {
    let stored: any = null;
    try {
      stored = Storage.get<string>(KEEPALIVE_MODE_KEY);
    } catch {}
    this.modeExplicit = stored === 'audio' || stored === 'location' || stored === 'audioAndLocation';
    this.keepAliveMode = normalizeKeepAliveMode(stored);
  }

  public static get(): ProcessGuardian {
    if (!ProcessGuardian.instance) {
      ProcessGuardian.instance = new ProcessGuardian();
    }
    return ProcessGuardian.instance;
  }

  public getKeepAliveMode(): KeepAliveMode {
    return this.keepAliveMode;
  }

  public setKeepAliveMode(mode: KeepAliveMode): void {
    const next = normalizeKeepAliveMode(mode);
    const changed = next !== this.keepAliveMode;
    this.keepAliveMode = next;
    this.modeExplicit = true;
    try {
      Storage.set(KEEPALIVE_MODE_KEY, next);
    } catch {}
    if (!changed) return;
    console.log('[Guardian] 🔁 后台保活模式切换为:', next);
    if (this.enabled) {
      void this.switchKeepAliveMode(next);
    }
  }

  /**
   * 未在 LocalDNS 内显式选择过模式时，采用宿主/系统当前已持有的模式（如宿主设置里选了位置），
   * 避免启动时用默认 audio 把宿主的 location 请求切走
   */
  private adoptHostMode(state: any): void {
    if (this.modeExplicit || !state) return;
    const m = state.requestedMode;
    if (m === 'location' || m === 'audio' || m === 'audioAndLocation') {
      if (m !== this.keepAliveMode) {
        this.keepAliveMode = m as KeepAliveMode;
        console.log('[Guardian] 🧭 采用宿主当前后台保活模式:', m);
      }
    }
  }

  private async switchKeepAliveMode(next: KeepAliveMode): Promise<void> {
    try {
      if (typeof BackgroundKeeper !== 'undefined' && BackgroundKeeper.stopKeepAlive) {
        await BackgroundKeeper.stopKeepAlive();
      }
    } catch {}
    if (next === 'audio' && this.locationStreamStarted) {
      this.stopLocationStream();
    }
    await this.ensureKeepAlive();
  }

  /**
   * 启动看门狗守护
   */
  public start(): void {
    if (this.watchdogTimer) return;
    this.enabled = true;
    console.log('[Guardian] 🛡 启动进程守护巡检看门狗 (间隔 6 秒)...');

    // 1. 立即按当前选择的模式激活一次系统后台长驻保活
    void this.ensureKeepAlive();

    // 2. 启动核心看门狗巡检定时器（每 6 秒一次）
    this.watchdogTimer = setInterval(() => {
      this.checkAndHeal();
    }, 6000);

    // 3. 注册生命周期钩子
    this.registerLifecycleHooks();
  }

  /**
   * 停止看门狗守护
   */
  public stop(): void {
    if (this.watchdogTimer) {
      clearInterval(this.watchdogTimer);
      this.watchdogTimer = null;
    }
    this.enabled = false;
    if (typeof BackgroundKeeper !== 'undefined' && BackgroundKeeper.stopKeepAlive) {
      try {
        void BackgroundKeeper.stopKeepAlive();
      } catch {}
    }
    this.stopLocationStream();
    console.log('[Guardian] 进程守护已停止');
  }

  /**
   * 核心看门狗巡检与自愈逻辑
   */
  public async checkAndHeal(): Promise<boolean> {
    if (!this.enabled || this.isChecking) return true;
    this.isChecking = true;
    this.lastCheckAt = Date.now();
    let healed = false;

    try {
      // 检查 A: 本地 DNS 服务真实状态 + 环回探活（防止后台恢复后 socket 失效导致假活）
      const server = LocalDnsServer.get();
      let needsRestart = !server.isHealthy();
      if (!needsRestart) {
        const probeOk = await server.probeLoopbackHealth(1500);
        if (probeOk) {
          this.consecutiveProbeFails = 0;
        } else {
          this.consecutiveProbeFails++;
          if (this.consecutiveProbeFails >= 2) {
            console.warn('[Guardian] ⚠️ 本地服务环回探活连续 2 次失败，判定假死，准备重建端口...');
            needsRestart = true;
          }
        }
      }
      if (needsRestart) {
        console.warn('[Guardian] ⚠️ 检测到本地服务未运行或底层端口异常，看门狗正在原地重启...');
        const port = server.getPort() || 9099;
        server.stop();
        const res = server.start(port);
        if (res.success) {
          this.consecutiveProbeFails = 0;
          this.autoHealedCount++;
          healed = true;
          console.log('[Guardian] ✅ 本地服务已自愈复活，端口:', res.port, 'HTTPS:', res.httpsPort);
        }
      }

      // 检查 B: BackgroundKeeper 系统后台保活状态（按本脚本当前选择的模式判定）
      if (typeof BackgroundKeeper !== 'undefined') {
        let state: any = null;
        if (typeof BackgroundKeeper.getState === 'function') {
          try {
            state = await BackgroundKeeper.getState();
          } catch {}
        }

        // 宿主已持有可能被选中的模式时优先采用，绝不用默认 audio 覆盖
        this.adoptHostMode(state);
        // 不再用旧的 App 级音频字段 status/isActive 判定：选了位置模式时音频必然为 idle
        const needsKeepAlive = !this.isModeActive(state, this.keepAliveMode);
        if (needsKeepAlive) {
          console.warn('[Guardian] ⚠️ 后台保活中断或失活，按当前模式自愈申请:', this.keepAliveMode, state);
          const ok = await this.ensureKeepAlive();
          if (ok) {
            this.autoHealedCount++;
            healed = true;
            console.log('[Guardian] ✅ 后台保活已按模式自愈夺回:', this.keepAliveMode, '自愈总计:', this.autoHealedCount);
          }
        } else {
          this.lastKeeperFailure = null;
        }
      }
    } catch (e) {
      console.error('[Guardian] 巡检异常:', e);
    } finally {
      this.isChecking = false;
    }

    return healed;
  }

  /**
   * 判定所选保活模式涉及的资源是否都处于 active
   * 新运行时：requestedMode + modeStates / activeModes
   * 旧运行时：只有 App 级音频字段，仅对 audio 模式兜底
   */
  private isModeActive(state: any, mode: KeepAliveMode): boolean {
    if (!state) return false;
    const resources = modeResources(mode);
    if ('requestedMode' in state || state.modeStates) {
      if (state.requestedMode !== mode) return false;
      for (const r of resources) {
        const ms = state.modeStates && state.modeStates[r];
        if (ms) {
          if (ms.status !== 'active') return false;
        } else if (Array.isArray(state.activeModes)) {
          if (!state.activeModes.includes(r)) return false;
        }
      }
      return true;
    }
    if (mode === 'audio') return state.status === 'active' && !!state.isActive;
    return false;
  }

  private async readKeeperState(): Promise<any> {
    if (typeof BackgroundKeeper === 'undefined' || typeof BackgroundKeeper.getState !== 'function') {
      return null;
    }
    try {
      return await BackgroundKeeper.getState();
    } catch {
      return null;
    }
  }

  private describeFailure(state: any, mode: KeepAliveMode): string | null {
    if (!state) return null;
    const parts: string[] = [];
    for (const r of modeResources(mode)) {
      const ms = state.modeStates && state.modeStates[r];
      if (!ms) continue;
      if (ms.status === 'active') continue;
      parts.push(`${r}: ${ms.status}${ms.lastFailure ? ' (' + ms.lastFailure + ')' : ''}`);
    }
    if (!parts.length && state.lastFailure) parts.push(String(state.lastFailure));
    return parts.length ? parts.join('；') : null;
  }

  /**
   * 位置保活前必须在前台取得定位权限（后台模式需「始终」）
   */
  private async ensureLocationUpdates(): Promise<{ ok: boolean; detail: string | null }> {
    if (typeof Location === 'undefined' || !Location.startUpdatingLocation) {
      return { ok: false, detail: '当前运行环境不支持 Location API' };
    }
    if (this.locationStreamStarted && this.locationAuthMode === 'always') {
      return { ok: true, detail: null };
    }
    const now = Date.now();
    if (this.lastLocationAttemptAt && now - this.lastLocationAttemptAt < 30000) {
      return {
        ok: this.locationAuthMode === 'always',
        detail: this.locationAuthMode === 'always'
          ? null
          : `定位权限为 ${this.locationAuthMode ?? '未授权'}，需在 系统设置 → 隐私与安全性 → 定位服务 → Scripting 选择「始终」`,
      };
    }
    this.lastLocationAttemptAt = now;
    try {
      const res = await Location.startUpdatingLocation({ requestAlwaysAuthorization: true });
      this.locationStreamStarted = true;
      this.locationAuthMode = res?.mode ?? null;
      if (res?.mode !== 'always') {
        return {
          ok: false,
          detail: `定位权限为 ${res?.mode ?? '未知'}，需在 系统设置 → 隐私与安全性 → 定位服务 → Scripting 选择「始终」才能在后台持续保活`,
        };
      }
      return { ok: true, detail: null };
    } catch (e: any) {
      return { ok: false, detail: `请求定位权限/定位更新失败: ${String(e?.message || e)}` };
    }
  }

  private stopLocationStream(): void {
    if (typeof Location !== 'undefined' && Location.stopUpdatingLocation) {
      try {
        Location.stopUpdatingLocation();
      } catch {}
    }
    this.locationStreamStarted = false;
  }

  /**
   * 确保 BackgroundKeeper 按当前选择的模式处于活跃长驻状态
   */
  public async ensureKeepAlive(): Promise<boolean> {
    if (typeof BackgroundKeeper === 'undefined' || !BackgroundKeeper.keepAlive) {
      this.lastKeeperFailure = '当前运行环境不支持 BackgroundKeeper';
      return false;
    }
    if (!this.modeExplicit) {
      const hostState = await this.readKeeperState();
      this.adoptHostMode(hostState);
    }
    const mode = this.keepAliveMode;
    let locationDetail: string | null = null;
    if (mode === 'location' || mode === 'audioAndLocation') {
      const loc = await this.ensureLocationUpdates();
      if (!loc.ok) locationDetail = loc.detail;
    }
    try {
      const ok = await BackgroundKeeper.keepAlive(mode);
      if (ok) {
        this.lastKeeperFailure = null;
        return true;
      }
      const state = await this.readKeeperState();
      const detail = this.describeFailure(state, mode);
      this.lastKeeperFailure = [detail, locationDetail].filter(Boolean).join('；') || 'keepAlive 返回 false';
      console.warn('[Guardian] ⚠️ keepAlive 申请失败:', mode, this.lastKeeperFailure);
      return false;
    } catch (e: any) {
      this.lastKeeperFailure = [locationDetail, `keepAlive 请求异常: ${String(e?.message || e)}`].filter(Boolean).join('；');
      console.warn('[Guardian] keepAlive 请求失败:', e);
      return false;
    }
  }

  /**
   * 注册生命周期钩子（前后台切换强化守护）
   */
  private registerLifecycleHooks(): void {
    if (this.hooksRegistered) return;
    this.hooksRegistered = true;

    if (typeof Script.enableMinimize === 'function') {
      try {
        Script.enableMinimize(true);
      } catch {}
    }

    if (typeof Script.onMinimize === 'function') {
      try {
        Script.onMinimize(() => {
          console.log('[Guardian] 监听到 App 收起/切后台，执行保活加固与内存整理...');
          this.ensureKeepAlive();
          this.cleanupMemory();
        });
      } catch {}
    }

    if (typeof Script.onResume === 'function') {
      try {
        Script.onResume(() => {
          console.log('[Guardian] 监听到 App 唤醒恢复，立刻校验服务与保活状态...');
          this.checkAndHeal();
        });
      } catch {}
    }
  }

  /**
   * 内存整理：清理过期无用缓存，防 Jetsam 杀手
   */
  public cleanupMemory(): void {
    try {
      CacheManager.get().cleanup();
    } catch (e) {
      console.warn('[Guardian] 内存缓存整理异常:', e);
    }
  }

  public async getStatus(): Promise<GuardianStatus> {
    const server = LocalDnsServer.get();
    let mode = this.keepAliveMode;
    let keeperStatus = 'unsupported';
    let keeperActive = false;
    let keeperRequested = false;
    let lastFailure: string | null = null;
    let requestedMode: string | null = null;
    let activeModes: string[] = [];
    let modeStates: Record<string, KeepAliveResourceState> | null = null;

    if (typeof BackgroundKeeper !== 'undefined') {
      try {
        if (typeof BackgroundKeeper.getState === 'function') {
          const s: any = await BackgroundKeeper.getState();
          this.adoptHostMode(s);
          mode = this.keepAliveMode;
          requestedMode = s.requestedMode ?? null;
          activeModes = Array.isArray(s.activeModes) ? s.activeModes.slice() : [];
          modeStates = s.modeStates ?? null;
          keeperActive = this.isModeActive(s, mode);
          keeperRequested = requestedMode != null ? requestedMode === mode : !!s.requested;
          if (modeStates && modeResources(mode).some(r => modeStates![r])) {
            const bad = modeResources(mode)
              .map(r => modeStates![r])
              .find(ms => ms && ms.status !== 'active');
            keeperStatus = bad ? bad.status : 'active';
          } else {
            keeperStatus = s.status || (keeperActive ? 'active' : 'inactive');
          }
          const fail = this.describeFailure(s, mode);
          if (fail) lastFailure = fail;
          if (!lastFailure && !keeperActive) {
            lastFailure = this.lastKeeperFailure || (s.lastFailure ? String(s.lastFailure) : null);
          }
        } else {
          keeperActive = mode === 'audio' ? !!(await BackgroundKeeper.isActive) : false;
          keeperStatus = keeperActive ? 'active' : 'inactive';
        }
      } catch (e: any) {
        lastFailure = String(e?.message || e);
      }
    }

    return {
      enabled: this.enabled,
      keeperStatus,
      keeperActive,
      keeperRequested,
      lastFailure,
      keepAliveMode: mode,
      requestedMode,
      activeModes,
      modeStates,
      locationAuthorization: this.locationAuthMode,
      serverRunning: server.isHealthy(),
      serverPort: server.getPort(),
      autoHealedCount: this.autoHealedCount,
      uptimeSeconds: Math.floor((Date.now() - this.startedAt) / 1000),
      startedAt: this.startedAt,
      lastCheckAt: this.lastCheckAt
    };
  }

  public setEnabled(en: boolean): void {
    this.enabled = en;
    if (en) {
      void this.ensureKeepAlive();
    } else {
      if (typeof BackgroundKeeper !== 'undefined' && BackgroundKeeper.stopKeepAlive) {
        try {
          void BackgroundKeeper.stopKeepAlive();
        } catch {}
      }
      this.stopLocationStream();
    }
  }
}
