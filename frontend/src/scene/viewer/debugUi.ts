import type { ReplayShot } from './viewerContracts.js'

interface DebugUiDeps {
  L: { technicalEvidence: string; [key: string]: string }
  escapeText(value: unknown): string
  isDestroyed(): boolean
  getCurrentTargetId(): number | null
}

export function createDebugUi(deps: DebugUiDeps) {
    const { L, escapeText, isDestroyed } = deps
    let shotReplayError = '';

function shotErrorHtml() {
            if (!shotReplayError) return '';
            return '<div class="ctrl-row" style="color:var(--red);"><b>射击复现错误</b></div>'
                + '<div class="ctrl-row" style="color:var(--red);font-size:11px;">' + escapeText(shotReplayError) + '</div>';
        }

function clearShotError() {
            shotReplayError = '';
            const el = document.getElementById('shot-replay-error');
            if (el) { el.textContent = ''; el.style.display = 'none'; }
        }

function showShotError(msg: string): void {
            if (isDestroyed()) return;
            shotReplayError = msg;
            console.error('[shot-replay] ' + msg);
            const alert = document.getElementById('shot-replay-error');
            if (alert) { alert.textContent = msg; alert.style.display = 'block'; }
            const st = document.getElementById('turret-controls');
            if (st) {
                st.style.display = 'block';
                st.innerHTML = shotErrorHtml();
            }
        }

function fmt3(x: number, y: number, z: number): string { return '(' + x.toFixed(1) + ', ' + y.toFixed(1) + ', ' + z.toFixed(1) + ')'; }
function dbgReset() {
            let w = document.getElementById('debug-info');
            if (!w) {
                w = document.createElement('div');
                w.id = 'debug-info';
                (document.getElementById('corner-tr') || document.body).appendChild(w);
            }
            w.replaceChildren();
            const heading = document.createElement('h4');
            heading.textContent = L.technicalEvidence;
            w.appendChild(heading);
        }

function dbgInfo(id: string, color: string, name: string, text: string): void {
            const w = document.getElementById('debug-info');
            if (!w) return;
            let r = document.getElementById(id);
            if (!r) {
                r = document.createElement('div');
                r.id = id; r.className = 'dbg-row';
                r.innerHTML = '<span class="dbg-dot" style="background:' + color + '"></span>'
                    + '<span class="dbg-name">' + name + '</span><span class="dbg-val"></span>';
                w.appendChild(r);
            }
            const val = r.querySelector('.dbg-val');
            if (val) val.textContent = text;
        }

function setupShotDebug(extraRefresh: ((on: boolean) => void) | null): void {
            const panel = document.getElementById('turret-controls');
            if (panel) {
                const evidence = document.createElement('details');
                evidence.className = 'armor-evidence';
                const summary = document.createElement('summary');
                summary.textContent = L.technicalEvidence;
                evidence.appendChild(summary);
                for (const row of [...panel.children]) {
                    if (!row.querySelector('#time-scrub')) evidence.appendChild(row);
                }
                const coordinates = document.getElementById('debug-info');
                if (coordinates) evidence.appendChild(coordinates);
                panel.appendChild(evidence);
            }
            window.__debugOn = false;
            window.__debugSetVisible = function(on: boolean) {
                window.__debugOn = on;
                if (window.__worldAnno) window.__worldAnno.visible = on;
                if (window.__worldSegGroup) window.__worldSegGroup.visible = on;
                // 红色弹着点是 __worldAnno 的子对象：父组可见不会显示自身 visible=false 的子对象，需单独同步
                if (window.__worldImpactMk) window.__worldImpactMk.visible = on;
                if (window.__shooterMuzzleMk) window.__shooterMuzzleMk.visible = on;
                if (window.__shooterMuzzleLine) window.__shooterMuzzleLine.visible = on;
                if (extraRefresh) extraRefresh(on);
                const st = document.getElementById('turret-controls');
                if (st) st.style.display = on ? 'block' : 'none';
                const di = document.getElementById('debug-info');
                if (di) di.style.display = on ? 'block' : 'none';
            };
        }

function shellIdParts(gid: number | null | undefined): { local: number; nation: number } | null {
            if (!gid) return null;
            return { local: gid >> 8, nation: gid & 0xff };
        }

function decodeModules(mask: number | null | undefined): string[] {
            const NAMES = ['引擎','弹药架','油箱','右履带','左履带','火炮','?37','观察装置','?39','?40','?41','?42','?43'];
            const out: string[] = [];
            if (!mask) return out;
            for (let b = 0; b < 13; b++) if (mask & (1 << b)) out.push(NAMES[b] || ('bit' + b));
            return out;
        }

function srQualityIssues(s: ReplayShot): string[] {
            const q = s.quality;
            const issues: string[] = [];
            if (!q) return issues;
            if (q.target_dead) issues.push('受击方开火前已死亡（残骸命中，按未命中处理）');
            if (q.shooter_pos_from_muzzle) issues.push('射手位置为炮口坐标兜底');
            if (q.target_anchor_src === 'nearest') issues.push('命中通知缺失，目标锚点回退命中时刻最近包');
            else if (q.target_anchor_src === 'extrapolated') issues.push('命中通知缺失，目标锚点按末段速度外推');
            else if (q.target_anchor_src === 'filtered') issues.push('命中通知缺失，目标锚点回退命中时刻插值');
            if ((q.turret_degraded || []).includes('target')) issues.push('目标炮塔角降级为车体朝向');
            if ((q.turret_degraded || []).includes('shooter')) issues.push('射手炮塔角降级为车体朝向');
            if (q.shell_from_broadcast) issues.push('弹种来自开火广播兜底');
            if (q.shell_from_terrain) issues.push('弹种来自地形命中广播兜底（0x1b）');
            if (q.shooter_pitch_from_velocity) issues.push('射手炮管俯仰由弹道推算');
            if (q.dmg_unattributed) issues.push('伤害未记账');
            if (s.target_name && !s.shell_id) issues.push('弹种未知');
            if (s.target_name && s.game_hit_result === 255) issues.push('服务器未通知命中结果');
            return issues;
        }
    return {
        shotErrorHtml, clearShotError, showShotError,
        dbgReset, dbgInfo, fmt3, setupShotDebug,
        shellIdParts, decodeModules, srQualityIssues,
        getShotReplayError: () => shotReplayError,
    };
}
